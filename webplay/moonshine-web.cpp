// Moonshine browser play helper. One process per browser viewer, started by Moonshine on the host PC.
//
// It receives one stream from the host engine over localhost with the Moonlight protocol (moonlight-common-c,
// our patched copy) and forwards it to a browser over WebRTC (libdatachannel). H.264 video and Opus audio are
// passed through as they are, without re-encoding. Input comes back from the browser on a data channel and goes
// to the host engine, which applies the viewer's permissions exactly as for any other device.
//
// Moonshine talks to it on stdin/stdout, one JSON object per line:
//   in : {"type":"init","iceServers":[{"urls":[...],"username":"","credential":""}]}
//        {"type":"answer","sdp":"..."}           the browser's answer to our offer
//        {"type":"candidate","candidate":"...","mid":"..."}
//        {"type":"start",...}                     after the host accepted /launch: see startStream()
//        {"type":"stop"}                          (or stdin closing)
//   out: {"type":"offer","sdp":"..."}, {"type":"candidate",...}, {"type":"connected"}, {"type":"streaming"},
//        {"type":"status","poor":bool}, {"type":"ended","code":n,"reason":"..."}
// Logs go to stderr. `moonshine-web --make-cert` prints {"cert":"PEM","key":"PEM"} for a new viewer identity.
//
// GPL-3.0, like the rest of Moonshine.

#include <rtc/rtc.hpp>
#include <nlohmann/json.hpp>
#include <Limelight.h>

#include <openssl/bio.h>
#include <openssl/bn.h>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/rand.h>
#include <openssl/x509.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

using json = nlohmann::json;
using Clock = std::chrono::steady_clock;

namespace {

// ---- Output to Moonshine ---------------------------------------------------------------------------------

std::mutex outMutex;

void emit(const json &j) {
  const std::string line = j.dump(-1, ' ', false, json::error_handler_t::replace) + "\n";
  std::lock_guard<std::mutex> lock(outMutex);
  fwrite(line.data(), 1, line.size(), stdout);
  fflush(stdout);
}

void logLine(const char *format, ...) {
  va_list args;
  va_start(args, format);
  vfprintf(stderr, format, args);
  va_end(args);
  fflush(stderr);
}

// ---- State ----------------------------------------------------------------------------------------------

std::shared_ptr<rtc::PeerConnection> pc;
std::shared_ptr<rtc::Track> videoTrack;
std::shared_ptr<rtc::Track> audioTrack;
std::shared_ptr<rtc::DataChannel> inputChannel;
std::vector<rtc::Candidate> earlyCandidates; // arrived before the answer
bool haveAnswer = false;

std::atomic<bool> peerConnected {false};
std::atomic<bool> streaming {false};     // LiStartConnection succeeded: input may be sent
std::atomic<bool> starting {false};
std::thread startThread;

std::mutex quitMutex;
std::condition_variable quitCv;
bool quitRequested = false;
int quitCode = 0;
std::string quitReason;

const Clock::time_point t0 = Clock::now();

void requestQuit(int code, const std::string &reason) {
  std::lock_guard<std::mutex> lock(quitMutex);
  if (quitRequested) return;
  quitRequested = true;
  quitCode = code;
  quitReason = reason;
  quitCv.notify_all();
}

double secondsSinceStart() {
  return std::chrono::duration<double>(Clock::now() - t0).count();
}

// ---- Video: frames from the host go straight into WebRTC ------------------------------------------------

std::vector<std::byte> frame;
std::atomic<bool> needKeyframe {true}; // the browser can only start (or recover) on a full frame

int drSetup(int videoFormat, int width, int height, int fps, void *, int) {
  logLine("video: format 0x%x %dx%d@%d\n", videoFormat, width, height, fps);
  return videoFormat == VIDEO_FORMAT_H264 ? 0 : -1;
}

int drSubmit(PDECODE_UNIT du) {
  if (!videoTrack || !videoTrack->isOpen()) {
    needKeyframe = true;
    return DR_OK; // nobody to show it to yet
  }
  if (needKeyframe) {
    if (du->frameType != FRAME_TYPE_IDR) return DR_NEED_IDR; // the library asks the host for one and waits
    needKeyframe = false;
  }
  frame.resize(static_cast<size_t>(du->fullLength));
  size_t offset = 0;
  for (PLENTRY e = du->bufferList; e; e = e->next) {
    if (offset + static_cast<size_t>(e->length) > frame.size()) break;
    memcpy(frame.data() + offset, e->data, static_cast<size_t>(e->length));
    offset += static_cast<size_t>(e->length);
  }
  try {
    videoTrack->sendFrame(frame.data(), offset, rtc::FrameInfo(std::chrono::duration<double>(secondsSinceStart())));
  } catch (const std::exception &e) {
    logLine("video send: %s\n", e.what());
  }
  return DR_OK;
}

// ---- Audio: Opus packets go straight into WebRTC, with evenly spaced timestamps -------------------------

int samplesPerFrame = 480;
double audioNext = -1; // seconds: when the next packet's audio starts

int arInit(int, const POPUS_MULTISTREAM_CONFIGURATION opus, void *, int) {
  logLine("audio: %d Hz, %d channels, %d streams, %d samples per packet\n", opus->sampleRate, opus->channelCount,
       opus->streams, opus->samplesPerFrame);
  // A stereo stream (1 stream, 1 coupled) is plain Opus, which is all a browser takes.
  if (opus->streams != 1 || opus->channelCount > 2) return -1;
  samplesPerFrame = opus->samplesPerFrame > 0 ? opus->samplesPerFrame : 480;
  return 0;
}

void arPlay(char *data, int length) {
  const double step = samplesPerFrame / 48000.0;
  const double now = secondsSinceStart();
  // Keep timestamps evenly spaced (the browser's audio buffer expects that), but follow the clock if the
  // host paused or we fell behind.
  if (audioNext < 0 || audioNext < now - 0.1 || audioNext > now + 0.1) audioNext = now;
  const double at = audioNext;
  audioNext += step;
  if (!data || length <= 0 || !audioTrack || !audioTrack->isOpen()) return; // lost packet: leave a gap
  try {
    audioTrack->sendFrame(reinterpret_cast<const std::byte *>(data), static_cast<size_t>(length),
                          rtc::FrameInfo(std::chrono::duration<double>(at)));
  } catch (const std::exception &e) {
    logLine("audio send: %s\n", e.what());
  }
}

// ---- Connection events from the host engine -------------------------------------------------------------

void sendToBrowser(const json &j) {
  auto channel = inputChannel;
  if (!channel || !channel->isOpen()) return;
  try {
    channel->send(j.dump());
  } catch (...) {
  }
}

void clStageFailed(int stage, int code) {
  logLine("stage %s failed: %d\n", LiGetStageName(stage), code);
  emit({{"type", "failed"}, {"stage", LiGetStageName(stage)}, {"code", code}});
}

void clStarted() {
  streaming = true;
  emit({{"type", "streaming"}});
}

void clTerminated(int code) {
  streaming = false;
  requestQuit(code, code == ML_ERROR_GRACEFUL_TERMINATION ? "host ended the stream" : "connection to the host was lost");
}

void clLog(const char *format, ...) {
  va_list args;
  va_start(args, format);
  vfprintf(stderr, format, args);
  va_end(args);
}

void clRumble(unsigned short pad, unsigned short low, unsigned short high) {
  sendToBrowser(json::array({"r", pad, low, high}));
}

void clStatus(int status) {
  emit({{"type", "status"}, {"poor", status == CONN_STATUS_POOR}});
}

// ---- Starting the stream (after Moonshine did /launch or /resume) ---------------------------------------

struct StartInfo {
  std::string address, appVersion, gfeVersion, sessionUrl;
  int codecSupport = 0, width = 1280, height = 720, fps = 60, bitrate = 10000;
  unsigned char key[16] {}, iv[16] {};
};
StartInfo startInfo; // must outlive the stream: the library keeps the string pointers

bool parseHex(const std::string &hex, unsigned char *out, size_t size) {
  if (hex.size() != size * 2) return false;
  for (size_t i = 0; i < size; i++) {
    unsigned int byte = 0;
    if (sscanf(hex.c_str() + i * 2, "%2x", &byte) != 1) return false;
    out[i] = static_cast<unsigned char>(byte);
  }
  return true;
}

void startStream(const json &m) {
  if (starting.exchange(true)) return;
  StartInfo &s = startInfo;
  s.address = m.value("address", std::string("127.0.0.1"));
  s.appVersion = m.value("appVersion", std::string());
  s.gfeVersion = m.value("gfeVersion", std::string());
  s.sessionUrl = m.value("sessionUrl", std::string());
  s.codecSupport = m.value("codecSupport", 0);
  s.width = std::clamp(m.value("width", 1280), 320, 3840);
  s.height = std::clamp(m.value("height", 720), 240, 2160);
  s.fps = std::clamp(m.value("fps", 60), 10, 120);
  s.bitrate = std::clamp(m.value("bitrate", 10000), 500, 150000);
  const int keyId = m.value("riKeyId", 0);
  if (!parseHex(m.value("riKey", std::string()), s.key, sizeof s.key)) {
    requestQuit(-1, "bad stream key");
    return;
  }
  // The library takes the key id as the first 4 bytes of the IV, big-endian (as Moonlight does).
  s.iv[0] = static_cast<unsigned char>((keyId >> 24) & 0xFF);
  s.iv[1] = static_cast<unsigned char>((keyId >> 16) & 0xFF);
  s.iv[2] = static_cast<unsigned char>((keyId >> 8) & 0xFF);
  s.iv[3] = static_cast<unsigned char>(keyId & 0xFF);

  startThread = std::thread([] {
    StartInfo &s = startInfo;
    SERVER_INFORMATION server;
    LiInitializeServerInformation(&server);
    server.address = s.address.c_str();
    server.serverInfoAppVersion = s.appVersion.c_str();
    server.serverInfoGfeVersion = s.gfeVersion.c_str();
    server.rtspSessionUrl = s.sessionUrl.empty() ? nullptr : s.sessionUrl.c_str();
    server.serverCodecModeSupport = s.codecSupport;

    STREAM_CONFIGURATION config;
    LiInitializeStreamConfiguration(&config);
    config.width = s.width;
    config.height = s.height;
    config.fps = s.fps;
    config.bitrate = s.bitrate;
    config.packetSize = 1392;
    config.streamingRemotely = STREAM_CFG_LOCAL; // the host is on this PC
    config.audioConfiguration = AUDIO_CONFIGURATION_STEREO;
    config.supportedVideoFormats = VIDEO_FORMAT_H264;
    config.clientRefreshRateX100 = s.fps * 100;
    config.colorSpace = COLORSPACE_REC_709;
    config.colorRange = COLOR_RANGE_LIMITED;
    config.encryptionFlags = ENCFLG_AUDIO;
    memcpy(config.remoteInputAesKey, s.key, sizeof s.key);
    memcpy(config.remoteInputAesIv, s.iv, sizeof s.iv);

    CONNECTION_LISTENER_CALLBACKS listener;
    LiInitializeConnectionCallbacks(&listener);
    listener.stageFailed = clStageFailed;
    listener.connectionStarted = clStarted;
    listener.connectionTerminated = clTerminated;
    listener.logMessage = clLog;
    listener.rumble = clRumble;
    listener.connectionStatusUpdate = clStatus;

    DECODER_RENDERER_CALLBACKS video;
    LiInitializeVideoCallbacks(&video);
    video.setup = drSetup;
    video.submitDecodeUnit = drSubmit;
    video.capabilities = CAPABILITY_DIRECT_SUBMIT;

    AUDIO_RENDERER_CALLBACKS audio;
    LiInitializeAudioCallbacks(&audio);
    audio.init = arInit;
    audio.decodeAndPlaySample = arPlay;
    audio.capabilities = CAPABILITY_DIRECT_SUBMIT | CAPABILITY_SLOW_OPUS_DECODER; // 10 ms packets: fewer, and what browsers expect

    const int err = LiStartConnection(&server, &config, &listener, &video, &audio, nullptr, 0, nullptr, 0);
    if (err != 0) {
      starting = false;
      requestQuit(err, "could not connect to the host");
    }
  });
}

void stopStream() {
  if (startThread.joinable()) {
    if (!streaming) LiInterruptConnection();
    startThread.join();
  }
  if (starting) {
    streaming = false;
    LiStopConnection();
    starting = false;
  }
}

// ---- Input from the browser ------------------------------------------------------------------------------

short clampShort(long long v) {
  return static_cast<short>(std::clamp<long long>(v, -32768, 32767));
}

void handleInput(const std::string &text) {
  if (!streaming) return;
  json m;
  try {
    m = json::parse(text);
  } catch (...) {
    return;
  }
  if (!m.is_array() || m.empty() || !m[0].is_string()) return;
  const std::string kind = m[0];
  auto num = [&](size_t i) -> long long {
    return i < m.size() && m[i].is_number() ? m[i].get<long long>() : 0;
  };
  try {
    if (kind == "k") { // key: Windows key code, down, modifiers
      const long long code = num(1);
      if (code <= 0 || code > 0xFE) return;
      LiSendKeyboardEvent2(static_cast<short>(0x8000 | code), num(2) ? KEY_ACTION_DOWN : KEY_ACTION_UP,
                           static_cast<char>(num(3) & 0x1F), 0);
    } else if (kind == "m") { // relative mouse move (pointer locked)
      LiSendMouseMoveEvent(clampShort(num(1)), clampShort(num(2)));
    } else if (kind == "p") { // absolute mouse position within w x h
      const long long w = num(3), h = num(4);
      if (w <= 0 || h <= 0) return;
      LiSendMousePositionEvent(clampShort(num(1)), clampShort(num(2)), clampShort(w), clampShort(h));
    } else if (kind == "b") { // mouse button 1-5, down
      const long long button = num(1);
      if (button < BUTTON_LEFT || button > BUTTON_X2) return;
      LiSendMouseButtonEvent(num(2) ? BUTTON_ACTION_PRESS : BUTTON_ACTION_RELEASE, static_cast<int>(button));
    } else if (kind == "w") { // vertical wheel, 120 per notch, positive = up
      LiSendHighResScrollEvent(clampShort(num(1)));
    } else if (kind == "h") { // horizontal wheel, positive = right
      LiSendHighResHScrollEvent(clampShort(num(1)));
    } else if (kind == "ga") { // controller arrived: pad, active mask, type, capabilities, buttons it has
      const long long pad = num(1);
      if (pad < 0 || pad > 15) return;
      LiSendControllerArrivalEvent(static_cast<uint8_t>(pad), static_cast<uint16_t>(num(2)),
                                   static_cast<uint8_t>(num(3)), static_cast<uint32_t>(num(5)),
                                   static_cast<uint16_t>(num(4)));
    } else if (kind == "g") { // controller state: pad, active mask, buttons, LT, RT, LX, LY, RX, RY
      const long long pad = num(1);
      if (pad < 0 || pad > 15) return;
      LiSendMultiControllerEvent(static_cast<short>(pad), static_cast<short>(num(2)), static_cast<int>(num(3)),
                                 static_cast<unsigned char>(std::clamp<long long>(num(4), 0, 255)),
                                 static_cast<unsigned char>(std::clamp<long long>(num(5), 0, 255)),
                                 clampShort(num(6)), clampShort(num(7)), clampShort(num(8)), clampShort(num(9)));
    } else if (kind == "idr") {
      LiRequestIdrFrame();
    }
  } catch (...) {
  }
}

// ---- WebRTC ------------------------------------------------------------------------------------------------

// "stun:host:port", "turn:host:port?transport=udp" -> libdatachannel servers. TURN over TCP/TLS is left out:
// the ICE library used here only does UDP (the browser side can still use them).
void addIceServers(rtc::Configuration &config, const json &servers) {
  if (!servers.is_array()) return;
  for (const auto &s : servers) {
    std::vector<std::string> urls;
    if (s.contains("urls")) {
      if (s["urls"].is_string()) urls.push_back(s["urls"]);
      else if (s["urls"].is_array())
        for (const auto &u : s["urls"]) if (u.is_string()) urls.push_back(u);
    }
    const std::string user = s.value("username", std::string());
    const std::string pass = s.value("credential", std::string());
    for (const auto &url : urls) {
      const bool stun = url.rfind("stun:", 0) == 0;
      const bool turn = url.rfind("turn:", 0) == 0;
      if (!stun && !turn) continue;
      std::string rest = url.substr(5);
      std::string query;
      if (auto q = rest.find('?'); q != std::string::npos) {
        query = rest.substr(q + 1);
        rest = rest.substr(0, q);
      }
      if (turn && query.find("transport=tcp") != std::string::npos) continue;
      std::string host = rest;
      uint16_t port = 3478;
      if (auto c = rest.rfind(':'); c != std::string::npos && rest.find(']') == std::string::npos) {
        host = rest.substr(0, c);
        port = static_cast<uint16_t>(std::atoi(rest.c_str() + c + 1));
      }
      if (host.empty() || port == 0) continue;
      try {
        if (stun) config.iceServers.emplace_back(host, port);
        else config.iceServers.emplace_back(host, port, user, pass, rtc::IceServer::RelayType::TurnUdp);
      } catch (const std::exception &e) {
        logLine("ice server %s: %s\n", url.c_str(), e.what());
      }
    }
  }
}

void initPeer(const json &m) {
  if (pc) return;
  rtc::Configuration config;
  addIceServers(config, m.value("iceServers", json::array()));
  config.disableAutoNegotiation = true; // one offer, once everything is added
  pc = std::make_shared<rtc::PeerConnection>(config);

  pc->onLocalDescription([](rtc::Description d) {
    emit({{"type", d.typeString()}, {"sdp", std::string(d)}});
  });
  pc->onLocalCandidate([](rtc::Candidate c) {
    emit({{"type", "candidate"}, {"candidate", c.candidate()}, {"mid", c.mid()}});
  });
  pc->onStateChange([](rtc::PeerConnection::State state) {
    if (state == rtc::PeerConnection::State::Connected) {
      if (!peerConnected.exchange(true)) emit({{"type", "connected"}});
    } else if (state == rtc::PeerConnection::State::Failed) {
      requestQuit(-2, "the browser connection failed");
    } else if (state == rtc::PeerConnection::State::Closed) {
      requestQuit(-3, "the browser left");
    }
  });

  // Video and audio in separate streams: browsers then play each as soon as it arrives instead of holding
  // the video back to line it up with the audio (which costs latency in a game).
  const std::string cname = "moonshine";

  // Video: H.264, sent as the host encodes it.
  {
    const rtc::SSRC ssrc = 0x4D53'0001;
    rtc::Description::Video media("video", rtc::Description::Direction::SendOnly);
    media.addH264Codec(96, "profile-level-id=42e01f;packetization-mode=1;level-asymmetry-allowed=1");
    media.addSSRC(ssrc, cname, "moonshine-video", "video");
    videoTrack = pc->addTrack(media);
    auto rtp = std::make_shared<rtc::RtpPacketizationConfig>(ssrc, cname, 96, rtc::H264RtpPacketizer::ClockRate);
    auto packetizer = std::make_shared<rtc::H264RtpPacketizer>(rtc::NalUnit::Separator::StartSequence, rtp);
    packetizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(rtp));
    packetizer->addToChain(std::make_shared<rtc::RtcpNackResponder>(4096)); // resend lost packets of big frames
    packetizer->addToChain(std::make_shared<rtc::PliHandler>([] {
      needKeyframe = true;
      if (streaming) LiRequestIdrFrame();
    }));
    videoTrack->setMediaHandler(packetizer);
    videoTrack->onOpen([] {
      needKeyframe = true;
      if (streaming) LiRequestIdrFrame();
    });
  }

  // Audio: Opus stereo.
  {
    const rtc::SSRC ssrc = 0x4D53'0002;
    rtc::Description::Audio media("audio", rtc::Description::Direction::SendOnly);
    media.addOpusCodec(111, "minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1");
    media.addSSRC(ssrc, cname, "moonshine-audio", "audio");
    audioTrack = pc->addTrack(media);
    auto rtp = std::make_shared<rtc::RtpPacketizationConfig>(ssrc, cname, 111, rtc::OpusRtpPacketizer::DefaultClockRate);
    auto packetizer = std::make_shared<rtc::OpusRtpPacketizer>(rtp);
    packetizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(rtp));
    audioTrack->setMediaHandler(packetizer);
  }

  // Input (and rumble back): reliable and in order, so a released key or button is never lost.
  inputChannel = pc->createDataChannel("input");
  inputChannel->onMessage([](rtc::message_variant message) {
    if (const auto *text = std::get_if<std::string>(&message)) handleInput(*text);
  });

  pc->setLocalDescription(rtc::Description::Type::Offer);
}

void handleAnswer(const json &m) {
  if (!pc || haveAnswer) return;
  pc->setRemoteDescription(rtc::Description(m.value("sdp", std::string()), "answer"));
  haveAnswer = true;
  for (auto &c : earlyCandidates) pc->addRemoteCandidate(c);
  earlyCandidates.clear();
}

void handleCandidate(const json &m) {
  const std::string candidate = m.value("candidate", std::string());
  if (!pc || candidate.empty()) return; // empty: end of candidates
  rtc::Candidate c(candidate, m.value("mid", std::string()));
  if (haveAnswer) pc->addRemoteCandidate(c);
  else earlyCandidates.push_back(c);
}

// ---- A certificate for a new browser viewer -------------------------------------------------------------

int makeCert() {
  EVP_PKEY *key = EVP_RSA_gen(2048);
  X509 *cert = X509_new();
  if (!key || !cert) return 1;
  X509_set_version(cert, 2);
  unsigned char serial[8];
  RAND_bytes(serial, sizeof serial);
  serial[0] &= 0x7F;
  BIGNUM *bn = BN_bin2bn(serial, sizeof serial, nullptr);
  BN_to_ASN1_INTEGER(bn, X509_get_serialNumber(cert));
  BN_free(bn);
  X509_gmtime_adj(X509_getm_notBefore(cert), 0);
  X509_gmtime_adj(X509_getm_notAfter(cert), 60L * 60 * 24 * 365 * 20);
  X509_set_pubkey(cert, key);
  X509_NAME *name = X509_get_subject_name(cert);
  X509_NAME_add_entry_by_txt(name, "CN", MBSTRING_ASC, reinterpret_cast<const unsigned char *>("Moonshine Browser"), -1, -1, 0);
  X509_set_issuer_name(cert, name);
  if (!X509_sign(cert, key, EVP_sha256())) return 1;

  auto pem = [](auto write) {
    BIO *bio = BIO_new(BIO_s_mem());
    write(bio);
    char *data = nullptr;
    const long size = BIO_get_mem_data(bio, &data);
    std::string out(data, static_cast<size_t>(size));
    BIO_free(bio);
    return out;
  };
  const std::string certPem = pem([&](BIO *b) { PEM_write_bio_X509(b, cert); });
  const std::string keyPem = pem([&](BIO *b) { PEM_write_bio_PrivateKey(b, key, nullptr, nullptr, 0, nullptr, nullptr); });
  X509_free(cert);
  EVP_PKEY_free(key);
  emit({{"cert", certPem}, {"key", keyPem}});
  return 0;
}

} // namespace

int main(int argc, char **argv) {
#ifdef _WIN32
  _setmode(_fileno(stdout), _O_BINARY);
  _setmode(_fileno(stdin), _O_BINARY);
#endif
  if (argc > 1 && std::string(argv[1]) == "--make-cert") return makeCert();

  // libdatachannel logs to stdout by default, which would mix with our messages.
  rtc::InitLogger(rtc::LogLevel::Warning, [](rtc::LogLevel, std::string message) { logLine("rtc: %s\n", message.c_str()); });

  // Commands from Moonshine, on their own thread so the main thread can wait for the end.
  std::thread reader([] {
    std::string line;
    while (std::getline(std::cin, line)) {
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (line.empty()) continue;
      json m;
      try {
        m = json::parse(line);
      } catch (...) {
        logLine("bad command line\n");
        continue;
      }
      const std::string type = m.value("type", std::string());
      try {
        if (type == "init") initPeer(m);
        else if (type == "answer") handleAnswer(m);
        else if (type == "candidate") handleCandidate(m);
        else if (type == "start") startStream(m);
        else if (type == "idr") LiRequestIdrFrame();
        else if (type == "stop") break;
      } catch (const std::exception &e) {
        logLine("%s: %s\n", type.c_str(), e.what());
        if (type == "init" || type == "answer") {
          requestQuit(-4, std::string("browser connection set-up failed: ") + e.what());
          return;
        }
      }
    }
    requestQuit(0, "stopped");
  });
  reader.detach();

  {
    std::unique_lock<std::mutex> lock(quitMutex);
    quitCv.wait(lock, [] { return quitRequested; });
  }
  logLine("ending: %s\n", quitReason.c_str());
  stopStream();
  sendToBrowser(json::array({"end", quitReason}));
  emit({{"type", "ended"}, {"code", quitCode}, {"reason", quitReason}});
  if (pc) {
    try {
      pc->close();
    } catch (...) {
    }
  }
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  fflush(stdout);
  fflush(stderr);
  std::_Exit(0); // skip library teardown: this process only ever serves one viewer
}

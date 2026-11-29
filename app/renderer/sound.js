// Plays Moonshine's notice sounds for the app. This page is never shown, so a sound is heard even when the notice
// itself can't be drawn over a game.
window.moonshineSound.onPlay((id, reverse) => window.MoonshineSounds.play(id, reverse));

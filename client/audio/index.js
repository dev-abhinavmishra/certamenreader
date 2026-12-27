/* globals Audio */

// Clips are created on first use, not when this module loads. A page that
// never plays a sound (or has sound effects off) no longer downloads the mp3s.
export default class audio {
  static soundEffects = window.localStorage.getItem('sound-effects') === 'true';
  static #clips = new Map();

  static #clip (key, src) {
    let clip = this.#clips.get(key);
    if (!clip) {
      clip = new Audio();
      clip.preload = 'none';
      clip.src = src;
      this.#clips.set(key, clip);
    }
    return clip;
  }

  static get buzz () {
    return this.#clip('buzz', '/audio/buzz.mp3');
  }

  static get correct () {
    return this.#clip('correct', '/audio/correct.mp3');
  }

  static get incorrect () {
    return this.#clip('incorrect', '/audio/incorrect.mp3');
  }
}

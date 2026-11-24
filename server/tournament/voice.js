// The one place voice tournaments plug in. Voice mode (the question read as
// audio, answers given by voice) is not built yet: the data model and the
// websocket protocol carry `mode` / `answerMode`, and everything else asks
// this module whether voice can be used.
//
// To add voice later, implement the functions below (synthesis of the words a
// session reads, transcription of a spoken answer into the text that
// RoundSession grades) and make isVoiceAvailable() return true. The question
// text must stay on the server: audio is generated and streamed here, word by
// word like the text mode, never handed to the client as a whole question.

export const VOICE_UNAVAILABLE_MESSAGE = 'Voice tournaments are not available yet.';

/** Whether tournaments may use mode / answerMode 'voice'. */
export function isVoiceAvailable () {
  return false;
}

/**
 * Turns a spoken answer into text for grading.
 * @param {Buffer} _audio
 * @returns {Promise<string>}
 */
export async function transcribeAnswer (_audio) {
  throw new Error(VOICE_UNAVAILABLE_MESSAGE);
}

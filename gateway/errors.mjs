// An error whose message is a sentence that may be shown to the person, with its HTTP status.
export class Failure extends Error {
  constructor(status, message, { ambiguous = false, code } = {}) {
    super(message);
    this.status = status;
    this.ambiguous = ambiguous; // the action may or may not have happened
    if (code) this.code = code; // for the app to act on
  }
}

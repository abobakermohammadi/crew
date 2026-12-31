// Every error leaving the locker is one of these: our own sentence, never a URL (Telegram's URLs hold the bot token).
export class LockerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LockerError';
    this.code = code;
  }
}

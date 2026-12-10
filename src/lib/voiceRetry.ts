import { Logger } from "commandkit";

const VOICE_CONNECT_ATTEMPTS = 3;
const VOICE_CONNECT_RETRY_DELAY_MS = 1_500;

const RETRYABLE_VOICE_ERRORS = [
	"voice gateway WebSocket failed",
	"voice gateway closed during handshake",
	"voice gateway closed during setup",
	"voice connection timed out",
];

export function isRetryableVoiceError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);

	return RETRYABLE_VOICE_ERRORS.some((fragment) => message.includes(fragment));
}

export async function withVoiceConnectRetry<T>(operation: () => Promise<T>): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await operation();
		} catch (error) {
			if (attempt >= VOICE_CONNECT_ATTEMPTS || !isRetryableVoiceError(error)) {
				throw error;
			}

			Logger.warn(
				`Voice join attempt ${attempt}/${VOICE_CONNECT_ATTEMPTS} failed, retrying: ${error}`,
			);

			await new Promise((resolve) =>
				setTimeout(resolve, VOICE_CONNECT_RETRY_DELAY_MS * attempt),
			);
		}
	}
}

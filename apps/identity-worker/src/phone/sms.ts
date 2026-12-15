// Sending a text (up-phone PH-2).
//
// One small adapter so the provider can change with one file. The first is
// Twilio Programmable Messaging through a Messaging Service, with three
// runtime secrets: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and
// TWILIO_MESSAGING_SERVICE_SID. Nothing here logs the number or the body.

export interface SmsProvider {
  readonly name: string;
  send(to: string, body: string): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
}

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  messagingServiceSid: string;
  fetch?: typeof fetch;
}

export function createTwilioProvider(config: TwilioConfig): SmsProvider {
  const doFetch = config.fetch ?? fetch;
  return {
    name: "twilio",
    async send(to, body) {
      const form = new URLSearchParams({ To: to, MessagingServiceSid: config.messagingServiceSid, Body: body });
      try {
        const response = await doFetch(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`,
          {
            method: "POST",
            headers: {
              authorization: `Basic ${btoa(`${config.accountSid}:${config.authToken}`)}`,
              "content-type": "application/x-www-form-urlencoded",
            },
            body: form.toString(),
          },
        );
        if (!response.ok) return { ok: false, reason: `twilio_${response.status}` };
        const json = (await response.json().catch(() => ({}))) as { sid?: unknown };
        return { ok: true, id: typeof json.sid === "string" ? json.sid : "" };
      } catch {
        return { ok: false, reason: "twilio_unreachable" };
      }
    },
  };
}

export interface SmsEnv {
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_MESSAGING_SERVICE_SID?: string;
}

/** The configured provider, or null when its secrets are not all set. */
export function smsProviderFromEnv(env: SmsEnv): SmsProvider | null {
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_MESSAGING_SERVICE_SID) return null;
  return createTwilioProvider({
    accountSid: env.TWILIO_ACCOUNT_SID,
    authToken: env.TWILIO_AUTH_TOKEN,
    messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
  });
}

/** The text: the code, a warning, and the WebOTP line so phones offer to fill it in. */
export function codeMessage(code: string, webOtpHost: string | null): string {
  const lines = [`Your Up code is ${code}. Don't share it.`];
  if (webOtpHost) lines.push("", `@${webOtpHost} #${code}`);
  return lines.join("\n");
}

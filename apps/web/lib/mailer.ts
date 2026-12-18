import net from "node:net";
import tls from "node:tls";
import type { MailerAdapter } from "@datafest/core";

function normalizeRecipients(to: string | string[]): string[] {
  const list = Array.isArray(to) ? to : [to];
  return list.map((item) => item.trim()).filter(Boolean);
}

function createResendMailer(apiKey: string, fromEmail: string): MailerAdapter {
  return {
    supportsIsolate: true,
    async sendEmail(input) {
      const recipients = normalizeRecipients(input.to);
      const headers: Record<string, string> = {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      };
      if (input.idempotencyKey) {
        headers["idempotency-key"] = input.idempotencyKey.slice(0, 256);
      }
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers,
        body: JSON.stringify({
          from: fromEmail,
          to: recipients,
          subject: input.subject,
          text: input.text,
          ...(input.html ? { html: input.html } : {}),
          ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw new Error(`Resend API error (${res.status}): ${msg.slice(0, 240)}`);
      }
      const payload = (await res.json().catch(() => ({}))) as { id?: string };
      return { providerMessageId: payload.id };
    },
  };
}

type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
};

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").trim();
}

function assertSafeSmtpToken(value: string, label: string): string {
  if (!value || /[\r\n\0<>\s]/.test(value)) {
    throw new Error(`Invalid SMTP ${label}.`);
  }
  return value;
}

export function extractEmailAddress(raw: string): string {
  if (/[\r\n\0]/.test(raw)) {
    throw new Error("Invalid email address: control characters are forbidden.");
  }
  const trimmed = raw.trim();
  let candidate: string;
  if (trimmed.includes("<") || trimmed.includes(">")) {
    const match = /^[^<>]*<([^<>]+)>$/.exec(trimmed);
    if (!match || !match[1]) {
      throw new Error("Invalid email address format.");
    }
    candidate = match[1].trim();
  } else {
    candidate = trimmed;
  }
  assertSafeSmtpToken(candidate, "email address");
  const atIndex = candidate.indexOf("@");
  if (atIndex <= 0 || atIndex !== candidate.lastIndexOf("@") || atIndex === candidate.length - 1) {
    throw new Error("Invalid email address.");
  }
  return candidate;
}

function dotStuffBody(text: string): string {
  return text
    .replace(/\r?\n/g, "\r\n")
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

async function sendSmtpMessage(
  cfg: SmtpConfig,
  input: {
    to: string[];
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
  },
): Promise<{ providerMessageId?: string }> {
  if (input.to.length === 0) {
    throw new Error("At least one recipient email address is required.");
  }
  const fromAddr = extractEmailAddress(cfg.from);
  const rcptAddrs = input.to.map((rcpt) => extractEmailAddress(rcpt));
  const rawDomain = fromAddr.split("@")[1] || "localhost";
  const ehloDomain = assertSafeSmtpToken(rawDomain, "EHLO domain");

  return await new Promise((resolve, reject) => {
    let socket: net.Socket | tls.TLSSocket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
      : net.connect({ host: cfg.host, port: cfg.port });

    let settled = false;
    let buffer = "";
    let lineWaiters: Array<{
      resolve: (res: { code: number; lines: string[] }) => void;
      reject: (err: Error) => void;
    }> = [];
    let pendingLines: string[] = [];

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      const waiters = lineWaiters;
      lineWaiters = [];
      for (const w of waiters) w.reject(err);
      socket.destroy();
      reject(err);
    };

    const attachSocketListeners = (sock: net.Socket | tls.TLSSocket) => {
      sock.setTimeout(15_000, () => fail(new Error("SMTP connection timed out.")));
      sock.on("error", (err) => fail(err instanceof Error ? err : new Error(String(err))));
      sock.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        while (true) {
          const idx = buffer.indexOf("\r\n");
          if (idx === -1) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          pendingLines.push(line);
          if (/^\d{3} /.test(line)) {
            const code = Number.parseInt(line.slice(0, 3), 10);
            const lines = pendingLines;
            pendingLines = [];
            const waiter = lineWaiters.shift();
            if (waiter) waiter.resolve({ code, lines });
          }
        }
      });
    };

    const readReply = () =>
      new Promise<{ code: number; lines: string[] }>((res, rej) => {
        lineWaiters.push({ resolve: res, reject: rej });
      });

    const sendCommand = async (cmd: string, expectedCodes: number[]) => {
      socket.write(`${cmd}\r\n`);
      const reply = await readReply();
      if (!expectedCodes.includes(reply.code)) {
        throw new Error(`SMTP error (${reply.code}): ${reply.lines.join(" | ")}`);
      }
      return reply;
    };

    attachSocketListeners(socket);

    (async () => {
      const greeting = await readReply();
      if (greeting.code !== 220) {
        throw new Error(`Unexpected SMTP greeting (${greeting.code}).`);
      }

      let ehlo = await sendCommand(`EHLO ${ehloDomain}`, [250]);

      const supportsStartTls = ehlo.lines.some((l) => /STARTTLS/i.test(l));
      if (!cfg.secure && supportsStartTls) {
        await sendCommand("STARTTLS", [220]);
        socket.removeAllListeners("data");
        socket.removeAllListeners("error");
        socket.removeAllListeners("timeout");
        const upgraded = await new Promise<tls.TLSSocket>((res, rej) => {
          const tlsSock = tls.connect(
            { socket, servername: cfg.host },
            () => res(tlsSock),
          );
          tlsSock.once("error", rej);
        });
        socket = upgraded;
        buffer = "";
        pendingLines = [];
        attachSocketListeners(socket);
        ehlo = await sendCommand(`EHLO ${ehloDomain}`, [250]);
      }

      if (cfg.user && cfg.pass !== undefined) {
        const token = Buffer.from(`\0${cfg.user}\0${cfg.pass}`, "utf8").toString("base64");
        await sendCommand(`AUTH PLAIN ${token}`, [235]);
      }

      await sendCommand(`MAIL FROM:<${fromAddr}>`, [250]);
      for (const rcptAddr of rcptAddrs) {
        await sendCommand(`RCPT TO:<${rcptAddr}>`, [250, 251]);
      }

      await sendCommand("DATA", [354]);
      const messageId = `<${crypto.randomUUID()}@${ehloDomain}>`;
      const headers = [
        `From: ${sanitizeHeaderValue(cfg.from)}`,
        `To: ${input.to.map(sanitizeHeaderValue).join(", ")}`,
        `Subject: ${sanitizeHeaderValue(input.subject)}`,
        `Message-ID: ${messageId}`,
        `Date: ${new Date().toUTCString()}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        ...(input.replyTo ? [`Reply-To: ${sanitizeHeaderValue(input.replyTo)}`] : []),
      ];
      const payload = `${headers.join("\r\n")}\r\n\r\n${dotStuffBody(input.text)}\r\n.`;
      await sendCommand(payload, [250]);
      await sendCommand("QUIT", [221]).catch(() => undefined);

      if (!settled) {
        settled = true;
        socket.end();
        resolve({ providerMessageId: messageId });
      }
    })().catch((err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

function createSmtpMailer(cfg: SmtpConfig): MailerAdapter {
  return {
    supportsIsolate: false,
    async sendEmail(input) {
      const recipients = normalizeRecipients(input.to);
      return sendSmtpMessage(cfg, {
        to: recipients,
        subject: input.subject,
        text: input.text,
        html: input.html,
        replyTo: input.replyTo,
      });
    },
  };
}

export function createEnvMailerAdapter(): MailerAdapter | undefined {
  const provider = (process.env.DATAFEST_MAILER_PROVIDER ?? "").trim().toLowerCase();
  const fromEmail =
    process.env.DATAFEST_EMAIL_FROM?.trim() ||
    process.env.SMTP_FROM?.trim() ||
    "noreply@datafest.local";

  const resendKey = process.env.RESEND_API_KEY?.trim();
  if ((provider === "resend" || !provider) && resendKey) {
    return createResendMailer(resendKey, fromEmail);
  }

  const smtpHost =
    process.env.DATAFEST_SMTP_HOST?.trim() || process.env.SMTP_HOST?.trim();
  if ((provider === "smtp" || !provider) && smtpHost) {
    const portRaw = process.env.DATAFEST_SMTP_PORT ?? process.env.SMTP_PORT ?? "587";
    const port = Number.parseInt(portRaw, 10) || 587;
    const secureRaw = process.env.DATAFEST_SMTP_SECURE ?? process.env.SMTP_SECURE;
    const secure = secureRaw === "true" || port === 465;
    const user = process.env.DATAFEST_SMTP_USER?.trim() || process.env.SMTP_USER?.trim();
    const pass = process.env.DATAFEST_SMTP_PASS ?? process.env.SMTP_PASS;
    return createSmtpMailer({ host: smtpHost, port, secure, user, pass, from: fromEmail });
  }

  return undefined;
}

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({
  env: {
    EMAIL_PROVIDER: undefined as string | undefined,
    BREVO_API_KEY: undefined as string | undefined,
    MAILCHIMP_API_KEY: undefined as string | undefined,
    SES_REGION: undefined as string | undefined,
    SES_ACCESS_KEY_ID: undefined as string | undefined,
    SES_SECRET_ACCESS_KEY: undefined as string | undefined,
    AWS_REGION: undefined as string | undefined,
    EMAIL_FROM: "noreply@spartan.arkhins.com",
    EMAIL_FROM_NAME: undefined as string | undefined,
  },
  isProduction: false,
  sesSend: vi.fn(),
  sesConfig: vi.fn(),
  mailchimpSend: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  get env() {
    return state.env;
  },
  get isProduction() {
    return state.isProduction;
  },
}));

vi.mock("@aws-sdk/client-sesv2", () => {
  class SendEmailCommand {
    constructor(public input: unknown) {}
  }
  class SESv2Client {
    constructor(config: unknown) {
      state.sesConfig(config);
    }
    send = (command: InstanceType<typeof SendEmailCommand>) => state.sesSend(command.input);
  }
  return { SESv2Client, SendEmailCommand };
});

vi.mock("@mailchimp/mailchimp_transactional", () => ({
  default: () => ({ messages: { send: state.mailchimpSend } }),
}));

async function loadClient() {
  vi.resetModules();
  return import("@/lib/email/client");
}

beforeEach(() => {
  state.env = {
    EMAIL_PROVIDER: undefined,
    BREVO_API_KEY: undefined,
    MAILCHIMP_API_KEY: undefined,
    SES_REGION: undefined,
    SES_ACCESS_KEY_ID: undefined,
    SES_SECRET_ACCESS_KEY: undefined,
    AWS_REGION: undefined,
    EMAIL_FROM: "noreply@spartan.arkhins.com",
    EMAIL_FROM_NAME: undefined,
  };
  state.isProduction = false;
  state.sesConfig.mockReset();
  state.sesSend.mockReset().mockResolvedValue({ MessageId: "id" });
  state.mailchimpSend.mockReset().mockResolvedValue([{ email: "a@b.c", status: "sent" }]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("resolveEmailProvider", () => {
  it("uses an explicit EMAIL_PROVIDER over inference", async () => {
    state.env.EMAIL_PROVIDER = "ses";
    state.env.MAILCHIMP_API_KEY = "mc-key";
    const { resolveEmailProvider } = await loadClient();
    expect(resolveEmailProvider()).toBe("ses");
  });

  it("infers mailchimp from MAILCHIMP_API_KEY", async () => {
    state.env.MAILCHIMP_API_KEY = "mc-key";
    const { resolveEmailProvider } = await loadClient();
    expect(resolveEmailProvider()).toBe("mailchimp");
  });

  it("infers brevo from BREVO_API_KEY ahead of a Mailchimp key", async () => {
    state.env.BREVO_API_KEY = "brevo-key";
    state.env.MAILCHIMP_API_KEY = "mc-key";
    const { resolveEmailProvider } = await loadClient();
    expect(resolveEmailProvider()).toBe("brevo");
  });

  it("infers ses from SES_REGION", async () => {
    state.env.SES_REGION = "ap-south-1";
    const { resolveEmailProvider } = await loadClient();
    expect(resolveEmailProvider()).toBe("ses");
  });

  it("infers ses from AWS_REGION when no Mailchimp key is set", async () => {
    state.env.AWS_REGION = "us-east-1";
    const { resolveEmailProvider } = await loadClient();
    expect(resolveEmailProvider()).toBe("ses");
  });

  it("falls back to log when nothing is configured", async () => {
    const { resolveEmailProvider } = await loadClient();
    expect(resolveEmailProvider()).toBe("log");
  });
});

describe("sendEmail via SES", () => {
  beforeEach(() => {
    state.env.EMAIL_PROVIDER = "ses";
    state.env.AWS_REGION = "us-east-1";
  });

  it("sends one SES call per recipient so addresses are never shared", async () => {
    const { sendEmail } = await loadClient();
    await sendEmail({
      to: [{ email: "one@example.com" }, { email: "two@example.com", name: "Two" }],
      subject: "Hello",
      html: "<p>Hi</p>",
      text: "Hi",
    });

    expect(state.sesSend).toHaveBeenCalledTimes(2);
    const inputs = state.sesSend.mock.calls.map(([input]) => input);
    expect(inputs[0].Destination.ToAddresses).toEqual(["one@example.com"]);
    expect(inputs[1].Destination.ToAddresses).toEqual(['"Two" <two@example.com>']);
    inputs.forEach((input) => {
      expect(input.FromEmailAddress).toBe("noreply@spartan.arkhins.com");
      expect(input.Content.Simple.Subject.Data).toBe("Hello");
      expect(input.Content.Simple.Body.Html.Data).toBe("<p>Hi</p>");
      expect(input.Content.Simple.Body.Text.Data).toBe("Hi");
    });
  });

  it("signs in with the SES_* values when they are set", async () => {
    state.env.SES_REGION = "ap-south-1";
    state.env.SES_ACCESS_KEY_ID = "ses-id";
    state.env.SES_SECRET_ACCESS_KEY = "ses-secret";
    const { sendEmail } = await loadClient();
    await sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" });
    expect(state.sesConfig).toHaveBeenCalledWith({
      region: "ap-south-1",
      credentials: { accessKeyId: "ses-id", secretAccessKey: "ses-secret" },
    });
  });

  it("falls back to AWS_REGION and the default credential chain", async () => {
    const { sendEmail } = await loadClient();
    await sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" });
    expect(state.sesConfig).toHaveBeenCalledWith({ region: "us-east-1" });
  });

  it("sends under the configured sender name", async () => {
    state.env.EMAIL_FROM_NAME = "Spartan";
    const { sendEmail } = await loadClient();
    await sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" });
    expect(state.sesSend.mock.calls[0][0].FromEmailAddress).toBe(
      '"Spartan" <noreply@spartan.arkhins.com>'
    );
  });

  it("encodes names outside ASCII, which SES rejects as they are", async () => {
    const name = "செந்தில் குமார் Räikkönen";
    const { sendEmail } = await loadClient();
    await sendEmail({ to: [{ email: "one@example.com", name }], subject: "S", html: "<p>H</p>" });
    const [address] = state.sesSend.mock.calls[0][0].Destination.ToAddresses;
    expect(address).toMatch(/^[\x20-\x7e]+ <one@example\.com>$/);
    const words = [...address.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
    expect(words.every(([word]) => word.length <= 75)).toBe(true);
    expect(words.map(([, data]) => Buffer.from(data, "base64").toString("utf8")).join("")).toBe(name);
  });

  it("omits the text body when not provided", async () => {
    const { sendEmail } = await loadClient();
    await sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" });
    expect(state.sesSend.mock.calls[0][0].Content.Simple.Body.Text).toBeUndefined();
  });

  it("throws when any recipient send fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    state.sesSend
      .mockResolvedValueOnce({ MessageId: "ok" })
      .mockRejectedValueOnce(new Error("throttled"));
    const { sendEmail } = await loadClient();
    await expect(
      sendEmail({
        to: [{ email: "one@example.com" }, { email: "two@example.com" }],
        subject: "S",
        html: "<p>H</p>",
      })
    ).rejects.toThrow("SES failed to send to 1 of 2 recipient(s)");
    expect(consoleError).toHaveBeenCalled();
  });

  it("does nothing for an empty recipient list", async () => {
    const { sendEmail } = await loadClient();
    await sendEmail({ to: [], subject: "S", html: "<p>H</p>" });
    expect(state.sesSend).not.toHaveBeenCalled();
  });
});

describe("sendEmail via Brevo", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    state.env.EMAIL_PROVIDER = "brevo";
    state.env.BREVO_API_KEY = "brevo-key";
    state.env.EMAIL_FROM_NAME = "CTR Sports";
    fetchMock.mockReset().mockResolvedValue(new Response('{"messageId":"id"}', { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  it("sends one Brevo call per recipient with the sender name", async () => {
    const { sendEmail } = await loadClient();
    await sendEmail({
      to: [{ email: "one@example.com" }, { email: "two@example.com", name: "Two" }],
      subject: "Hello",
      html: "<p>Hi</p>",
      text: "Hi",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(init.method).toBe("POST");
    expect(init.headers["api-key"]).toBe("brevo-key");
    const bodies = fetchMock.mock.calls.map(([, call]) => JSON.parse(call.body));
    expect(bodies[0]).toEqual({
      sender: { email: "noreply@spartan.arkhins.com", name: "CTR Sports" },
      to: [{ email: "one@example.com" }],
      subject: "Hello",
      htmlContent: "<p>Hi</p>",
      textContent: "Hi",
    });
    expect(bodies[1].to).toEqual([{ email: "two@example.com", name: "Two" }]);
  });

  it("omits the sender name and text body when not provided", async () => {
    state.env.EMAIL_FROM_NAME = undefined;
    const { sendEmail } = await loadClient();
    await sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.sender).toEqual({ email: "noreply@spartan.arkhins.com" });
    expect(body.textContent).toBeUndefined();
  });

  it("throws when Brevo rejects any recipient", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock
      .mockResolvedValueOnce(new Response("{}", { status: 201 }))
      .mockResolvedValueOnce(new Response('{"code":"unauthorized"}', { status: 401 }));
    const { sendEmail } = await loadClient();
    await expect(
      sendEmail({
        to: [{ email: "one@example.com" }, { email: "two@example.com" }],
        subject: "S",
        html: "<p>H</p>",
      })
    ).rejects.toThrow("Brevo failed to send to 1 of 2 recipient(s)");
    expect(consoleError).toHaveBeenCalled();
  });

  it("throws a clear error when selected without an API key", async () => {
    state.env.BREVO_API_KEY = undefined;
    const { sendEmail } = await loadClient();
    await expect(
      sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" })
    ).rejects.toThrow("BREVO_API_KEY is not set");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sendEmail via Mailchimp", () => {
  beforeEach(() => {
    state.env.EMAIL_PROVIDER = "mailchimp";
    state.env.MAILCHIMP_API_KEY = "mc-key";
  });

  it("translates the message to the Mailchimp shape", async () => {
    const { sendEmail } = await loadClient();
    await sendEmail({
      to: [{ email: "one@example.com" }, { email: "two@example.com", name: "Two" }],
      subject: "Hello",
      html: "<p>Hi</p>",
      text: "Hi",
    });

    expect(state.mailchimpSend).toHaveBeenCalledWith({
      message: {
        from_email: "noreply@spartan.arkhins.com",
        subject: "Hello",
        html: "<p>Hi</p>",
        text: "Hi",
        to: [
          { email: "one@example.com", type: "to" },
          { email: "two@example.com", name: "Two", type: "to" },
        ],
      },
    });
  });

  it("logs per-recipient rejections without throwing", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    state.mailchimpSend.mockResolvedValue([
      { email: "one@example.com", status: "sent" },
      { email: "two@example.com", status: "rejected", reject_reason: "hard-bounce" },
    ]);
    const { sendEmail } = await loadClient();
    await expect(
      sendEmail({
        to: [{ email: "one@example.com" }, { email: "two@example.com" }],
        subject: "S",
        html: "<p>H</p>",
      })
    ).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("two@example.com: rejected (hard-bounce)")
    );
  });

  it("throws a clear error when selected without an API key", async () => {
    state.env.MAILCHIMP_API_KEY = undefined;
    const { sendEmail } = await loadClient();
    await expect(
      sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" })
    ).rejects.toThrow("MAILCHIMP_API_KEY is not set");
  });

  it("throws on a non-array (transport-failure) response instead of silently succeeding", async () => {
    // The Mailchimp client resolves an axios error object on transport failure
    // rather than rejecting; a non-array response must be treated as a failure.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    state.mailchimpSend.mockResolvedValue({ isAxiosError: true, message: "bad key" });
    const { sendEmail } = await loadClient();
    await expect(
      sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" })
    ).rejects.toThrow("Mailchimp transport failure");
    expect(consoleError).toHaveBeenCalled();
  });
});

describe("sendEmail via log provider", () => {
  it("logs instead of sending outside production", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sendEmail } = await loadClient();
    await sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" });
    expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining("one@example.com"));
    expect(state.sesSend).not.toHaveBeenCalled();
    expect(state.mailchimpSend).not.toHaveBeenCalled();
  });

  it("throws loudly in production when no provider is configured", async () => {
    state.isProduction = true;
    const { sendEmail } = await loadClient();
    await expect(
      sendEmail({ to: [{ email: "one@example.com" }], subject: "S", html: "<p>H</p>" })
    ).rejects.toThrow("No email provider configured");
  });
});

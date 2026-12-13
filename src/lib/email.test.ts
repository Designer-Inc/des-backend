import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env";
import { sendEmail } from "./email";

afterEach(() => vi.unstubAllGlobals());

describe("email provider", () => {
  it("uses console mode without network", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await sendEmail({ EMAIL_PROVIDER: "console" } as Env, {
      to: "buyer@example.com",
      template: "order_paid",
      data: { orderNumber: "DZ-1" }
    });
    expect(log).toHaveBeenCalledWith("email:stub", expect.objectContaining({ to: "buyer@example.com" }));
    log.mockRestore();
  });

  it("sends a Resend request with a rendered subject and body", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendEmail(
      { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "key", EMAIL_FROM: "no-reply@example.com" } as Env,
      { to: "buyer@example.com", template: "order_shipped", data: { orderNumber: "DZ-1", trackingNumber: "NP-1" } }
    );

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({ method: "POST" })
    );
    expect(body).toMatchObject({
      from: "no-reply@example.com",
      to: ["buyer@example.com"],
      subject: "Замовлення відправлено"
    });
    expect(body.text).toContain("NP-1");
  });

  it("renders delivery and moderation emails", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendEmail(
      { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "key", EMAIL_FROM: "no-reply@example.com" } as Env,
      { to: "buyer@example.com", template: "order_delivered", data: { orderNumber: "DZ-2" } }
    );
    await sendEmail(
      { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "key", EMAIL_FROM: "no-reply@example.com" } as Env,
      { to: "buyer@example.com", template: "moderation_approved", data: { orderNumber: "DZ-3" } }
    );

    const bodies = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).map(([, init]) =>
      JSON.parse(String(init.body))
    );
    expect(bodies[0].text).toContain("DZ-2");
    expect(bodies[1].subject).toBe("Дизайн опубліковано");
  });
});

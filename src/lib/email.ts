import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env";

export type EmailTemplate =
  | "welcome"
  | "order_created"
  | "order_paid"
  | "order_shipped"
  | "order_delivered"
  | "moderation_approved"
  | "moderation_rejected"
  | "invoice_issued"
  | "payment_failed"
  | "report_resolved";

export interface EmailInput {
  to: string;
  template: EmailTemplate;
  data: Record<string, unknown>;
}

function subject(template: EmailTemplate): string {
  const subjects: Record<EmailTemplate, string> = {
    welcome: "Вітаємо в «Дизайнері»",
    order_created: "Замовлення створено",
    order_paid: "Оплату отримано",
    order_shipped: "Замовлення відправлено",
    order_delivered: "Замовлення доставлено",
    moderation_approved: "Дизайн опубліковано",
    moderation_rejected: "Дизайн відхилено модерацією",
    invoice_issued: "Рахунок виставлено",
    payment_failed: "Оплата не пройшла",
    report_resolved: "Скаргу розглянуто"
  };
  return subjects[template];
}

function body(template: EmailTemplate, data: Record<string, unknown>): string {
  const order = String(data.orderNumber ?? "");
  const reason = String(data.reason ?? "");
  switch (template) {
    case "welcome":
      return "Акаунт створено. Тепер можна створювати макети й оформлювати замовлення.";
    case "order_created":
      return `Замовлення ${order} створено й очікує оплати.`;
    case "order_paid":
      return `Оплату за замовленням ${order} отримано. Ми почали підготовку до друку.`;
    case "order_shipped":
      return `Замовлення ${order} відправлено. Трек-номер: ${String(data.trackingNumber ?? "")}.`;
    case "order_delivered":
      return `Замовлення ${order} доставлено. Дякуємо за покупку.`;
    case "moderation_approved":
      return order
        ? `Макет замовлення ${order} схвалено, починаємо друк.`
        : "Ваш дизайн схвалено й додано до каталогу.";
    case "moderation_rejected":
      return order
        ? `Макет замовлення ${order} відхилено. Причина: ${reason}`
        : `Дизайн відхилено. Причина: ${reason}`;
    case "invoice_issued":
      return `Рахунок ${String(data.invoiceNumber ?? "")} до замовлення ${order} готовий до оплати.`;
    case "payment_failed":
      return `Оплата за замовленням ${order} не пройшла. Спробуйте ще раз.`;
    case "report_resolved":
      return data.hidden
        ? "Дякуємо за скаргу. Дизайн, на який ви скаржились, приховано."
        : "Дякуємо за скаргу. Порушень не виявлено.";
  }
}

function provider(env: Env): "console" | "resend" {
  return env.EMAIL_PROVIDER === "resend" ? "resend" : "console";
}

export async function sendEmail(env: Env, input: EmailInput): Promise<void> {
  if (provider(env) === "console") {
    console.log("email:stub", { to: input.to, template: input.template, data: input.data });
    return;
  }
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
    throw new Error("Resend is not configured");
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [input.to],
      subject: subject(input.template),
      text: body(input.template, input.data)
    })
  });
  if (!response.ok) {
    throw new Error(`Resend responded ${response.status}`);
  }
}

/** Надсилає лист користувачу; помилка email не відкочує бізнес-операцію. */
export async function sendUserEmail(
  admin: SupabaseClient,
  env: Env,
  userId: string,
  template: EmailTemplate,
  data: Record<string, unknown>
): Promise<void> {
  const { data: user } = await admin
    .from("users")
    .select("email")
    .eq("id", userId)
    .maybeSingle();
  const email = (user as unknown as { email?: string } | null)?.email;
  if (!email) return;
  try {
    await sendEmail(env, { to: email, template, data });
  } catch (error) {
    console.error("Failed to send email", { template, error });
  }
}

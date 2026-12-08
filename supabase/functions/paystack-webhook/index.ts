import {
  addOneCalendarMonth,
  createAdminClient,
  getCustomerCode,
  getObject,
  getPlanCode,
  getSubscriptionCode,
  getText,
  HttpError,
  jsonResponse,
  paystackRequest,
  PREMIUM_AMOUNT_KOBO,
  PREMIUM_CURRENCY,
  type PaystackTransaction,
  requireEnvironment,
  verifyWebhookSignature,
} from "../_shared/paystack.ts";

interface PaystackEvent {
  event?: string;
  data?: Record<string, unknown>;
}

interface SubscriptionRow {
  user_id: string;
  checkout_reference: string | null;
  paystack_customer_code: string | null;
  paystack_subscription_code: string | null;
}

const jsonRecord = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const rawBody = await request.text();
  const signature = request.headers.get("x-paystack-signature") || "";
  try {
    if (!await verifyWebhookSignature(rawBody, signature)) {
      return jsonResponse({ error: "Invalid webhook signature." }, 401);
    }

    const event = JSON.parse(rawBody) as PaystackEvent;
    const eventType = getText(event.event);
    const data = jsonRecord(event.data);
    const customerCode = getCustomerCode(data.customer);
    const subscriptionCode = getSubscriptionCode(data.subscription) ||
      getText(data.subscription_code);
    const reference = getText(data.reference);

    if (!eventType || !["charge.success", "subscription.create", "subscription.disable", "subscription.not_renew"].includes(eventType)) {
      return jsonResponse({ received: true });
    }

    const admin = createAdminClient();
    const subscription = await findSubscription(
      admin,
      reference,
      customerCode,
      subscriptionCode,
      getText(getObject(data.metadata).user_id),
    );
    if (!subscription) return jsonResponse({ received: true, ignored: true });

    const eventKey = eventType === "charge.success" && reference
      ? `${eventType}:${reference}`
      : `${eventType}:${subscriptionCode || customerCode || reference || "unknown"}`;
    const { error: eventError } = await admin.from("paystack_webhook_events")
      .insert({ event_key: eventKey, event_type: eventType });
    if (eventError?.code === "23505") return jsonResponse({ received: true, duplicate: true });
    if (eventError) throw new HttpError(500, "Could not record the Paystack event.");

    try {
      if (eventType === "charge.success") {
        await activateFromCharge(admin, subscription, data, reference);
      } else if (eventType === "subscription.create") {
        const values: Record<string, unknown> = {
          status: "active",
          updated_at: new Date().toISOString(),
        };
        if (customerCode) values.paystack_customer_code = customerCode;
        if (subscriptionCode) values.paystack_subscription_code = subscriptionCode;
        const { error } = await admin.from("premium_subscriptions")
          .update(values).eq("user_id", subscription.user_id);
        if (error) throw new HttpError(500, "Could not save the Paystack subscription.");
      } else {
        const { error } = await admin.from("premium_subscriptions")
          .update({ status: "cancelled", updated_at: new Date().toISOString() })
          .eq("user_id", subscription.user_id);
        if (error) throw new HttpError(500, "Could not save the Paystack cancellation.");
      }
    } catch (error) {
      const { error: removeError } = await admin.from("paystack_webhook_events")
        .delete().eq("event_key", eventKey);
      if (removeError) console.error("Could not clear the failed Paystack event record:", removeError);
      throw error;
    }

    return jsonResponse({ received: true });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unable to process Paystack webhook.";
    console.error("Paystack webhook processing failed:", error);
    return jsonResponse({ error: message }, status);
  }
});

async function findSubscription(
  admin: ReturnType<typeof createAdminClient>,
  reference: string | null,
  customerCode: string | null,
  subscriptionCode: string | null,
  metadataUserId: string | null,
): Promise<SubscriptionRow | null> {
  if (reference) {
    const result = await admin.from("premium_subscriptions")
      .select("user_id, checkout_reference, paystack_customer_code, paystack_subscription_code")
      .eq("checkout_reference", reference).maybeSingle();
    if (result.error) throw new HttpError(500, "Could not find the matching Premium checkout.");
    if (result.data) return result.data as SubscriptionRow;
  }
  if (subscriptionCode) {
    const result = await admin.from("premium_subscriptions")
      .select("user_id, checkout_reference, paystack_customer_code, paystack_subscription_code")
      .eq("paystack_subscription_code", subscriptionCode).maybeSingle();
    if (result.error) throw new HttpError(500, "Could not find the matching Paystack subscription.");
    if (result.data) return result.data as SubscriptionRow;
  }
  if (customerCode) {
    const result = await admin.from("premium_subscriptions")
      .select("user_id, checkout_reference, paystack_customer_code, paystack_subscription_code")
      .eq("paystack_customer_code", customerCode).maybeSingle();
    if (result.error) throw new HttpError(500, "Could not find the matching Paystack customer.");
    if (result.data) return result.data as SubscriptionRow;
  }
  if (metadataUserId) {
    const result = await admin.from("premium_subscriptions")
      .select("user_id, checkout_reference, paystack_customer_code, paystack_subscription_code")
      .eq("user_id", metadataUserId).maybeSingle();
    if (result.error) throw new HttpError(500, "Could not find the matching Premium account.");
    if (result.data) return result.data as SubscriptionRow;
  }
  return null;
}

async function activateFromCharge(
  admin: ReturnType<typeof createAdminClient>,
  subscription: SubscriptionRow,
  eventData: Record<string, unknown>,
  reference: string | null,
): Promise<void> {
  if (!reference) throw new HttpError(400, "The successful Paystack charge has no reference.");
  const transaction = await paystackRequest<PaystackTransaction>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
  );
  const metadata = getObject(transaction.metadata);
  const eventMetadata = getObject(eventData.metadata);
  const transactionUserId = getText(metadata.user_id) || getText(eventMetadata.user_id);
  const transactionPurpose = getText(metadata.purpose) || getText(eventMetadata.purpose);
  const expectedPlan = requireEnvironment("PAYSTACK_PLAN_CODE");
  const transactionPlan = getPlanCode(transaction.plan) || getText(transaction.plan_code);
  const transactionSubscriptionCode = getSubscriptionCode(transaction.subscription) ||
    getText(transaction.subscription_code);
  const initialCheckoutMatches = subscription.checkout_reference === reference &&
    transactionUserId === subscription.user_id &&
    transactionPurpose === "getjob_premium";
  const recurringSubscriptionMatches = Boolean(
    subscription.paystack_subscription_code &&
    transactionSubscriptionCode === subscription.paystack_subscription_code
  );
  const planMatches = transactionPlan === expectedPlan;

  if (
    transaction.status !== "success" ||
    transaction.amount !== PREMIUM_AMOUNT_KOBO ||
    transaction.currency !== PREMIUM_CURRENCY ||
    (transactionUserId && transactionUserId !== subscription.user_id) ||
    (transactionPlan && !planMatches) ||
    (!initialCheckoutMatches && !recurringSubscriptionMatches && !planMatches)
  ) {
    throw new HttpError(400, "The Paystack charge does not match the Premium subscription.");
  }

  const customerCode = getCustomerCode(transaction.customer) || getCustomerCode(eventData.customer);
  const subscriptionCode = transactionSubscriptionCode ||
    getSubscriptionCode(eventData.subscription) ||
    getText(eventData.subscription_code);
  const subscriptionData = jsonRecord(transaction.subscription);
  const nextPaymentDate = getText(subscriptionData.next_payment_date);
  const paidAt = getText(transaction.paid_at);
  const baseDate = paidAt && !Number.isNaN(Date.parse(paidAt)) ? new Date(paidAt) : new Date();
  const premiumUntil = nextPaymentDate && !Number.isNaN(Date.parse(nextPaymentDate))
    ? new Date(nextPaymentDate).toISOString()
    : addOneCalendarMonth(baseDate);

  const subscriptionUpdate: Record<string, unknown> = {
    status: "active",
    updated_at: new Date().toISOString(),
  };
  if (customerCode) subscriptionUpdate.paystack_customer_code = customerCode;
  if (subscriptionCode) subscriptionUpdate.paystack_subscription_code = subscriptionCode;
  const { error: subscriptionError } = await admin.from("premium_subscriptions")
    .update(subscriptionUpdate).eq("user_id", subscription.user_id);
  if (subscriptionError) throw new HttpError(500, "Could not save the Premium subscription.");

  const { error: entitlementError } = await admin.from("job_posting_entitlements").update({
    premium_until: premiumUntil,
    updated_at: new Date().toISOString(),
  }).eq("user_id", subscription.user_id);
  if (entitlementError) throw new HttpError(500, "Could not activate Premium posting access.");
}

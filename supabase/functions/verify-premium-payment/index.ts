import {
  addOneCalendarMonth,
  corsHeaders,
  getCustomerCode,
  getObject,
  getPlanCode,
  getSubscriptionCode,
  getText,
  getUserAndAdmin,
  HttpError,
  jsonResponse,
  paystackRequest,
  PREMIUM_AMOUNT_KOBO,
  PREMIUM_CURRENCY,
  type PaystackTransaction,
  requireEnvironment,
} from "../_shared/paystack.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  try {
    const { user, admin } = await getUserAndAdmin(request);
    const body = await request.json() as { reference?: unknown };
    const reference = getText(body.reference);
    if (!reference || !/^[A-Za-z0-9._-]{8,100}$/.test(reference)) {
      throw new HttpError(400, "Invalid payment reference.");
    }

    const { data: checkout, error: checkoutError } = await admin
      .from("premium_subscriptions")
      .select("checkout_reference")
      .eq("user_id", user.id)
      .maybeSingle();
    if (checkoutError) throw new HttpError(500, "Could not verify your checkout.");
    if (!checkout || checkout.checkout_reference !== reference) {
      throw new HttpError(403, "This checkout does not belong to your account.");
    }

    const transaction = await paystackRequest<PaystackTransaction>(
      `/transaction/verify/${encodeURIComponent(reference)}`,
    );
    const metadata = getObject(transaction.metadata);
    if (
      transaction.status !== "success" ||
      transaction.amount !== PREMIUM_AMOUNT_KOBO ||
      transaction.currency !== PREMIUM_CURRENCY ||
      metadata.user_id !== user.id ||
      metadata.purpose !== "getjob_premium"
    ) {
      throw new HttpError(402, "Paystack has not confirmed this Premium payment.");
    }

    const planCode = requireEnvironment("PAYSTACK_PLAN_CODE");
    const transactionPlan = getPlanCode(transaction.plan);
    if (transactionPlan && transactionPlan !== planCode) {
      throw new HttpError(402, "This payment is not for the GETJOB Premium plan.");
    }

    const subscription = getObject(transaction.subscription);
    const nextPaymentDate = getText(subscription.next_payment_date);
    const premiumUntil = nextPaymentDate && !Number.isNaN(Date.parse(nextPaymentDate))
      ? new Date(nextPaymentDate).toISOString()
      : addOneCalendarMonth(new Date());
    const customerCode = getCustomerCode(transaction.customer);
    const subscriptionCode = getSubscriptionCode(transaction.subscription);

    const { error: subscriptionError } = await admin.from("premium_subscriptions").update({
      paystack_customer_code: customerCode,
      paystack_subscription_code: subscriptionCode,
      status: "active",
      updated_at: new Date().toISOString(),
    }).eq("user_id", user.id);
    if (subscriptionError) throw new HttpError(500, "Payment was verified, but your subscription could not be saved.");

    const { error: entitlementError } = await admin.from("job_posting_entitlements").update({
      premium_until: premiumUntil,
      updated_at: new Date().toISOString(),
    }).eq("user_id", user.id);
    if (entitlementError) throw new HttpError(500, "Payment was verified, but Premium access could not be activated.");

    return jsonResponse({ premiumUntil });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unable to verify Premium payment.";
    if (status === 500) console.error("Premium payment verification failed:", error);
    return jsonResponse({ error: message }, status);
  }
});

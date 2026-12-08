import {
  corsHeaders,
  getUserAndAdmin,
  HttpError,
  jsonResponse,
  paystackRequest,
  PREMIUM_AMOUNT_KOBO,
  PREMIUM_CURRENCY,
  requireEnvironment,
} from "../_shared/paystack.ts";

interface CheckoutResponse {
  authorization_url: string;
  reference: string;
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  try {
    const { user, admin } = await getUserAndAdmin(request);
    if (!user.email) throw new HttpError(400, "Your account needs an email address for checkout.");

    const { data: entitlement, error: entitlementError } = await admin
      .from("job_posting_entitlements")
      .select("premium_until")
      .eq("user_id", user.id)
      .maybeSingle();
    if (entitlementError) throw new HttpError(500, "Could not read your job-posting plan.");
    if (entitlement?.premium_until && Date.parse(entitlement.premium_until) > Date.now()) {
      throw new HttpError(409, "Your Premium subscription is already active.");
    }

    const siteUrl = new URL(requireEnvironment("GETJOB_SITE_URL"));
    if (siteUrl.protocol !== "https:" && !(siteUrl.protocol === "http:" && siteUrl.hostname === "localhost")) {
      throw new HttpError(500, "GETJOB_SITE_URL must use HTTPS.");
    }
    siteUrl.searchParams.set("premium", "success");

    const planCode = requireEnvironment("PAYSTACK_PLAN_CODE");
    const checkout = await paystackRequest<CheckoutResponse>("/transaction/initialize", {
      method: "POST",
      body: JSON.stringify({
        email: user.email,
        amount: PREMIUM_AMOUNT_KOBO,
        currency: PREMIUM_CURRENCY,
        plan: planCode,
        callback_url: siteUrl.toString(),
        metadata: { user_id: user.id, purpose: "getjob_premium" },
      }),
    });
    if (!checkout.authorization_url || !checkout.reference) {
      throw new HttpError(502, "Paystack did not return a checkout link.");
    }

    const { error: saveError } = await admin.from("premium_subscriptions").upsert({
      user_id: user.id,
      checkout_reference: checkout.reference,
      paystack_customer_code: null,
      paystack_subscription_code: null,
      status: "pending",
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
    if (saveError) throw new HttpError(500, "Could not save your checkout session.");

    return jsonResponse({ authorizationUrl: checkout.authorization_url });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unable to start Premium checkout.";
    if (status === 500) console.error("Premium checkout initialization failed:", error);
    return jsonResponse({ error: message }, status);
  }
});

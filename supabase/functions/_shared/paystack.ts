import { createClient, type User } from "npm:@supabase/supabase-js@2";

export const PREMIUM_AMOUNT_KOBO = 1_000_000;
export const PREMIUM_CURRENCY = "NGN";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function requireEnvironment(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new HttpError(500, `Missing Edge Function secret: ${name}`);
  return value;
}

export function createAdminClient() {
  return createClient(
    requireEnvironment("SUPABASE_URL"),
    requireEnvironment("SUPABASE_SERVICE_ROLE_KEY"),
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

export async function getUserAndAdmin(request: Request) {
  const authorization = request.headers.get("Authorization");
  if (!authorization) throw new HttpError(401, "Sign in to continue.");

  const url = requireEnvironment("SUPABASE_URL");
  const anonKey = requireEnvironment("SUPABASE_ANON_KEY");
  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await userClient.auth.getUser();
  if (error || !data.user) throw new HttpError(401, "Your session is invalid or expired.");

  return { user: data.user as User, admin: createAdminClient() };
}

export async function paystackRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const secret = requireEnvironment("PAYSTACK_SECRET_KEY");
  const response = await fetch(`https://api.paystack.co${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const payload = await response.json() as { status?: boolean; message?: string; data?: T };
  if (!response.ok || !payload.status || payload.data === undefined) {
    throw new HttpError(502, payload.message || "Paystack could not complete the request.");
  }
  return payload.data;
}

export interface PaystackTransaction {
  status?: string;
  amount?: number;
  currency?: string;
  reference?: string;
  metadata?: unknown;
  customer?: unknown;
  subscription?: unknown;
  plan?: unknown;
  [key: string]: unknown;
}

export function getObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function getText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function getCustomerCode(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  return getText(getObject(value).customer_code);
}

export function getSubscriptionCode(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  const subscription = getObject(value);
  return getText(subscription.subscription_code) || getText(subscription.subscription);
}

export function getPlanCode(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  const plan = getObject(value);
  return getText(plan.plan_code) || getText(plan.plan);
}

export function addOneCalendarMonth(from: Date): string {
  const result = new Date(from);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result.toISOString();
}

export async function verifyWebhookSignature(payload: string, signature: string): Promise<boolean> {
  const secret = requireEnvironment("PAYSTACK_SECRET_KEY");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  const expected = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  if (signature.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ signature.toLowerCase().charCodeAt(index);
  }
  return difference === 0;
}

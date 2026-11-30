import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};

function reply(status: number, body: object) {
  return Response.json(body, { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, { error: "Method not allowed." });

  const token = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return reply(401, { error: "Sign in again before deleting your account." });

  let step = "configuration";
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) throw new Error("Missing server configuration");

    const admin = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    step = "verify-caller";
    const { data: { user }, error: authError } = await admin.auth.getUser(token);
    if (authError?.status && authError.status >= 500) throw authError;
    if (authError || !user) {
      return reply(401, { error: "Sign in again before deleting your account." });
    }

    const photos = admin.storage.from("plant-photos");
    for (let batch = 0; ; batch++) {
      step = "list-photos";
      const { data, error } = await photos.list(user.id, { limit: 100 });
      if (error) throw error;
      if (data.length === 0) break;
      // Uploads use flat file paths inside the user's folder.
      if (data.some((entry) => !entry.id) || batch === 50) {
        throw new Error("Photo cleanup is incomplete");
      }

      step = "remove-photos";
      const { error: removeError } = await photos.remove(
        data.map(({ name }) => `${user.id}/${name}`),
      );
      if (removeError) throw removeError;
    }

    step = "delete-auth-user";
    const { error } = await admin.auth.admin.deleteUser(user.id);
    if (error) throw error;

    return reply(200, { deleted: true });
  } catch {
    console.error("delete-account failed", { step });
    return reply(500, { error: "Could not finish deleting your account. Please try again." });
  }
});

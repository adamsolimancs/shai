import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Callback = (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
type AuthConfig = { providers: { id: string }[]; callbacks: { jwt: Callback; session: Callback } };

const nextAuthConfig: { current: AuthConfig | null } = { current: null };
const authSession = vi.fn();
const updateSession = vi.fn();

vi.mock("next-auth/providers/google", () => ({
  default: (options: Record<string, unknown>) => ({ id: "google", ...options }),
}));
vi.mock("next-auth", () => ({
  default: (config: AuthConfig) => {
    nextAuthConfig.current = config;
    return {
      handlers: { GET: vi.fn(), POST: vi.fn() },
      auth: authSession,
      signIn: vi.fn(),
      signOut: vi.fn(),
      unstable_update: updateSession,
    };
  },
}));

type RecordedRequest = { url: string; method: string; body: Record<string, unknown> | null };

const accountResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(status < 400 ? { ok: true, data } : { detail: data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const recordFetch = (respond: (request: RecordedRequest) => Response) => {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const request = {
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      };
      requests.push(request);
      return respond(request);
    }),
  );
  return requests;
};

const googleSignIn = (randomUserId: string) => ({
  token: { email: "fan@example.com", name: "Fan Name" },
  user: { id: randomUserId, email: "fan@example.com", name: "Fan Name", image: "https://img" },
  account: { provider: "google", providerAccountId: "001234567890", type: "oidc" },
  profile: { sub: "001234567890", email_verified: true },
  trigger: "signIn",
});

beforeEach(() => {
  vi.resetModules();
  nextAuthConfig.current = null;
  authSession.mockReset();
  updateSession.mockReset();
  vi.stubEnv("AUTH_SECRET", "test-secret");
  vi.stubEnv("BACKEND_API_KEY", "test-key");
  vi.stubEnv("BACKEND_API_BASE_URL", "http://backend.test");
  vi.stubEnv("GOOGLE_CLIENT_ID", "client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "client-secret");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// Emulate a transport that never completes headers or the body until cancelled.
const stallAccountRequest = (phase: "headers" | "body") => {
  vi.stubEnv("BACKEND_API_TIMEOUT_MS", "50");
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
    const stalled = new Promise<never>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
    });
    return phase === "headers" ? stalled : Promise.resolve({ ok: true, json: () => stalled });
  }));
};

describe("Google sign-in account sync", () => {
  it("keys the account and session by the stable provider subject", async () => {
    const requests = recordFetch(() =>
      accountResponse({
        auth_user_id: "google:001234567890",
        email: "fan@example.com",
        name: "Saved Name",
        username: "saved_user",
      }),
    );
    await import("@/auth");
    const jwt = nextAuthConfig.current!.callbacks.jwt;

    const first = await jwt(googleSignIn("random-uuid-1"));
    const second = await jwt(googleSignIn("random-uuid-2"));

    expect(requests.map((request) => request.body)).toEqual([
      {
        auth_user_id: "google:001234567890",
        email: "fan@example.com",
        email_verified: true,
        name: "Fan Name",
      },
      {
        auth_user_id: "google:001234567890",
        email: "fan@example.com",
        email_verified: true,
        name: "Fan Name",
      },
    ]);
    expect(first.sub).toBe("google:001234567890");
    expect(second.sub).toBe("google:001234567890");
    expect(second).toMatchObject({ name: "Saved Name", username: "saved_user", provider: "google" });
  });

  it("keeps a stable session identity when account sync is unavailable", async () => {
    recordFetch(() => accountResponse({ message: "Unavailable" }, 503));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await import("@/auth");

    const token = await nextAuthConfig.current!.callbacks.jwt(googleSignIn("random-uuid"));

    expect(token.sub).toBe("google:001234567890");
    expect(token.username).toBeNull();
  });

  it.each(["headers", "body"] as const)("finishes sign-in when account %s stall", async (phase) => {
    stallAccountRequest(phase);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await import("@/auth");

    const pending = nextAuthConfig.current!.callbacks.jwt(googleSignIn("random-uuid"));
    await vi.advanceTimersByTimeAsync(50);

    expect(await pending).toMatchObject({ sub: "google:001234567890", username: null });
    expect(log).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("what the session holds", () => {
  const callbacks = async () => {
    await import("@/auth");
    return nextAuthConfig.current!.callbacks;
  };
  const saved = { sub: "google:1", name: "Old Name", username: "old_name", email: "fan@example.com" };

  it("takes a saved name and username, and lets a username be removed", async () => {
    const { jwt } = await callbacks();
    const update = (user: unknown) => jwt({ token: { ...saved }, trigger: "update", session: { user } });
    expect(await update({ name: " New Name ", username: "New_Name" })).toMatchObject({ name: "New Name", username: "new_name" });
    expect(await update({ name: "New Name", username: null })).toMatchObject({ name: "New Name", username: null });
    expect(await update({ name: "New Name" })).toMatchObject({ username: "old_name" });
  });

  it("does not let an update change whose account it is", async () => {
    // Auth.js accepts updates from the browser too, so this comes from outside.
    const { jwt } = await callbacks();
    const token = await jwt({ token: { ...saved }, trigger: "update", session: { user: { id: "google:2", sub: "google:2", email: "other@example.com", name: "X" } } });
    expect(token).toMatchObject({ sub: "google:1", email: "fan@example.com" });
    for (const session of [null, "text", {}, { user: null }]) {
      expect(await jwt({ token: { ...saved }, trigger: "update", session })).toEqual(saved);
    }
  });

  it("gives pages the account id and the saved details", async () => {
    const { session } = await callbacks();
    expect(await session({ session: { user: { name: "Google Name" }, expires: "later" }, token: { ...saved, provider: "google", picture: 4 } })).toEqual({
      user: { id: "google:1", name: "Old Name", email: "fan@example.com", image: undefined, username: "old_name", provider: "google" },
      expires: "later",
    });
    // A session from before usernames existed.
    expect(await session({ session: { user: { name: "Google Name", email: "g@example.com" } }, token: {} })).toMatchObject({
      user: { id: "", name: "Google Name", email: "g@example.com", username: null, provider: null },
    });
  });

  it("offers Google only when both of its keys are set", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await import("@/auth")).hasGoogleOAuthConfigured).toBe(true);
    expect(nextAuthConfig.current!.providers).toHaveLength(1);
    vi.resetModules();
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    expect((await import("@/auth")).hasGoogleOAuthConfigured).toBe(false);
    expect(nextAuthConfig.current!.providers).toEqual([]);
    expect(quiet).toHaveBeenCalledOnce();
  });

  it("will not start without a secret to sign sessions with", async () => {
    vi.stubEnv("AUTH_SECRET", undefined);
    vi.stubEnv("NEXTAUTH_SECRET", undefined);
    await expect(import("@/auth")).rejects.toThrow(/AUTH_SECRET/);
  });
});

describe("updateProfileAction", () => {
  const profileForm = (name: string, username: string) => {
    const form = new FormData();
    form.set("name", name);
    form.set("username", username);
    return form;
  };

  const save = async (name: string, username = "") => {
    const { updateProfileAction } = await import("@/lib/profileActions");
    return updateProfileAction({ error: null, success: null }, profileForm(name, username));
  };
  const TRY_AGAIN = "We couldn’t save your profile. Please try again in a minute.";

  it.each([
    ["", "", "Display name is required."],
    ["   ", "", "Display name is required."],
    ["n".repeat(81), "", "Display name must be 80 characters or fewer."],
    ["Name", "ab", /^Username must be 3-24 characters/],
    ["Name", "a".repeat(25), /^Username must be 3-24 characters/],
    ["Name", "two words", /^Username must be 3-24 characters/],
    ["Name", "naïve", /^Username must be 3-24 characters/],
  ])("refuses the name %j with the username %j before asking the backend", async (name, username, error) => {
    authSession.mockResolvedValue({ user: { id: "google:1" } });
    const requests = recordFetch(() => accountResponse({}));
    expect(await save(name, username)).toEqual({ error: typeof error === "string" ? error : expect.stringMatching(error), success: null });
    expect(requests).toEqual([]);
  });

  it("sends nothing for a visitor who is not signed in, or whose session has no account", async () => {
    const requests = recordFetch(() => accountResponse({}));
    authSession.mockResolvedValue(null);
    expect((await save("Name")).error).toBe("You need to sign in to update your profile.");
    authSession.mockResolvedValue({ user: { id: "", name: "Name" } });
    expect((await save("Name")).error).toBe("Sign in again to update your profile.");
    expect(requests).toEqual([]);
  });

  it("removes a username that was cleared", async () => {
    authSession.mockResolvedValue({ user: { id: "google:1" } });
    const requests = recordFetch(() => accountResponse({ auth_user_id: "google:1", email: "fan@example.com", name: "Name", username: null }));
    expect((await save("Name", "  ")).success).toBe("Profile updated.");
    expect(requests[0].body).toEqual({ name: "Name", username: null });
    expect(updateSession).toHaveBeenCalledWith({ user: { name: "Name", username: null } });
  });

  it.each([
    ["the backend is down", () => { throw new TypeError("fetch failed"); }],
    ["its database is down", () => accountResponse({ message: "The database is not available." }, 503)],
    ["our key is wrong", () => accountResponse({ message: "Invalid or missing API key." }, 401)],
    ["something else answers", () => new Response("<html>Bad gateway</html>", { status: 502 })],
  ])("asks to try again, without the technical reason, when %s", async (_case, respond) => {
    authSession.mockResolvedValue({ user: { id: "google:1" } });
    recordFetch(respond);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await save("Name")).toEqual({ error: TRY_AGAIN, success: null });
    expect(updateSession).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
  });

  it.each(["headers", "body"] as const)("gives up when account %s stall", async (phase) => {
    authSession.mockResolvedValue({ user: { id: "google:001234567890", provider: "google" } });
    stallAccountRequest(phase);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { updateProfileAction } = await import("@/lib/profileActions");

    const pending = updateProfileAction({ error: null, success: null }, profileForm("Name", ""));
    await vi.advanceTimersByTimeAsync(50);

    expect(await pending).toEqual({ error: TRY_AGAIN, success: null });
    expect(updateSession).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("persists profile edits for the signed-in provider subject", async () => {
    authSession.mockResolvedValue({ user: { id: "google:001234567890", provider: "google" } });
    const requests = recordFetch(() =>
      accountResponse({
        auth_user_id: "google:001234567890",
        email: "fan@example.com",
        name: "New Name",
        username: "new_handle",
      }),
    );
    const { updateProfileAction } = await import("@/lib/profileActions");

    const result = await updateProfileAction(
      { error: null, success: null },
      profileForm(" New Name ", "New_Handle"),
    );

    expect(result).toEqual({ error: null, success: "Profile updated." });
    expect(requests).toEqual([
      {
        url: "http://backend.test/v1/user-accounts/by-auth-user/google%3A001234567890",
        method: "PATCH",
        body: { name: "New Name", username: "new_handle" },
      },
    ]);
    expect(updateSession).toHaveBeenCalledWith({ user: { name: "New Name", username: "new_handle" } });
  });

  it("does not update the session when the account record is missing", async () => {
    authSession.mockResolvedValue({ user: { id: "stale-session-id", provider: "google" } });
    recordFetch(() => accountResponse({ code: "NOT_FOUND", message: "Account not found." }, 404));
    const { updateProfileAction } = await import("@/lib/profileActions");

    const result = await updateProfileAction({ error: null, success: null }, profileForm("Name", ""));

    expect(result).toEqual({ error: "Sign in again to update your profile.", success: null });
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("surfaces username conflicts without updating the session", async () => {
    authSession.mockResolvedValue({ user: { id: "google:001234567890", provider: "google" } });
    recordFetch(() =>
      accountResponse({ code: "CONFLICT", message: "That username is already in use." }, 409),
    );
    const { updateProfileAction } = await import("@/lib/profileActions");

    const result = await updateProfileAction(
      { error: null, success: null },
      profileForm("Name", "taken_name"),
    );

    expect(result).toEqual({ error: "That username is already in use.", success: null });
    expect(updateSession).not.toHaveBeenCalled();
  });
});

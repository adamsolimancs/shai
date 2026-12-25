"use server";

import { auth, unstable_update } from "@/auth";
import { initialProfileFormState, type ProfileFormState } from "@/lib/profileFormState";
import { updateUserAccountProfile, type ApiError } from "@/lib/userAccountsApi";

const getField = (formData: FormData, key: string) => {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
};

export async function updateProfileAction(
  _prevState: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const session = await auth();

  if (!session?.user) {
    return {
      error: "You need to sign in to update your profile.",
      success: null,
    };
  }

  const name = getField(formData, "name");
  const username = getField(formData, "username").toLowerCase();

  if (!name) {
    return {
      error: "Display name is required.",
      success: null,
    };
  }

  if (name.length > 80) {
    return {
      error: "Display name must be 80 characters or fewer.",
      success: null,
    };
  }

  if (username && !/^[a-z0-9_]{3,24}$/i.test(username)) {
    return {
      error: "Username must be 3-24 characters and use only letters, numbers, or underscores.",
      success: null,
    };
  }

  let account;
  try {
    account = session.user.id
      ? await updateUserAccountProfile(session.user.id, {
          name,
          username: username || null,
        })
      : null;
  } catch (error) {
    // Only "that username is in use" is something the visitor can act on. The rest is ours,
    // such as "fetch failed" while the backend is down.
    const { status, message } = error as ApiError;
    if (status !== 409) console.error("[ShAI] profile update failed", error);
    return {
      error: status === 409 ? message : "We couldn’t save your profile. Please try again in a minute.",
      success: null,
    };
  }

  if (!account) {
    return {
      error: "Sign in again to update your profile.",
      success: null,
    };
  }

  await unstable_update({
    user: {
      name: account.name ?? name,
      username: account.username,
    },
  });

  return {
    ...initialProfileFormState,
    success: "Profile updated.",
  };
}

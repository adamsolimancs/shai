"use client";

import { useActionState, useState } from "react";

import { updateProfileAction } from "@/lib/profileActions";
import { initialProfileFormState } from "@/lib/profileFormState";

type ProfileFormProps = {
  email: string | null;
  initialName: string;
  initialUsername: string;
  fromGoogle: boolean;
};

export default function ProfileForm({ email, initialName, initialUsername, fromGoogle }: ProfileFormProps) {
  const [state, formAction, isPending] = useActionState(updateProfileAction, initialProfileFormState);
  // Controlled, because React resets plain fields after an action and would undo the edit.
  const [name, setName] = useState(initialName);
  const [username, setUsername] = useState(initialUsername);
  const label = "mb-1.5 block text-sm font-semibold";

  return (
    <form action={formAction} className="panel space-y-5 p-5 sm:p-6">
      <div>
        <label htmlFor="profile-name" className={label}>Display name</label>
        <input
          id="profile-name"
          name="name"
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="field"
          autoComplete="name"
          maxLength={80}
          required
        />
      </div>
      <div>
        <label htmlFor="profile-username" className={label}>
          Username <span className="font-normal text-muted">(optional)</span>
        </label>
        <input
          id="profile-username"
          name="username"
          type="text"
          value={username}
          onChange={(event) => setUsername(event.target.value.toLowerCase())}
          className="field"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={24}
          aria-describedby="profile-username-help"
        />
        <p id="profile-username-help" className="mt-1.5 text-sm text-muted">3 to 24 letters, numbers or underscores.</p>
      </div>
      {email ? (
        <div>
          <p className={label}>Email</p>
          <p className="break-words">{email}</p>
          {fromGoogle ? <p className="mt-0.5 text-sm text-muted">This comes from your Google account.</p> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" className="button button-primary" disabled={isPending}>
          {isPending ? "Saving…" : "Save changes"}
        </button>
        <p role="status" className={`text-sm font-medium ${state.error ? "text-bad" : "text-good"}`}>
          {isPending ? "" : (state.error ?? state.success)}
        </p>
      </div>
    </form>
  );
}

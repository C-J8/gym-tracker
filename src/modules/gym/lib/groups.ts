export type GroupSummary = {
  id: string;
  name: string;
  description: string | null;
  revision: number;
  is_admin: boolean;
  member_count: number;
};
export type GroupDetail = GroupSummary & {
  week_start: string;
  week_end: string;
  members: {
    id: string;
    display_name: string;
    is_admin: boolean;
    weekly_days: number;
  }[];
  checkins: {
    id: string;
    author: { id: string; display_name: string };
    workout_name: string;
    workout_date: string;
    note: string | null;
    created_at: string;
    can_remove: boolean;
  }[];
};
export type GroupInvite = { code: string; expires_at: string };

export function invitationCode(value: string): string {
  let code = value.trim();
  try {
    code = new URL(code).searchParams.get("convite") || "";
  } catch {
    /* A pasted code does not have to be a URL. */
  }
  return /^[A-Za-z0-9_-]{32}$/.test(code) ? code : "";
}

export function invitationLink(origin: string, code: string): string {
  const url = new URL("/academia", origin);
  url.searchParams.set("convite", code);
  return url.toString();
}

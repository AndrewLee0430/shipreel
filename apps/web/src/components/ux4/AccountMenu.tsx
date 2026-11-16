'use client';

import { OrganizationSwitcher, UserButton } from '@clerk/nextjs';

import { HOME_PATH, WELCOME_PATH } from '../../lib/auth-gate';

// The header's account controls (S7-W5, C2): Clerk's workspace switcher (switch, create, manage members and
// invitations, delete; Clerk shows the owner-only actions to owners only) and user menu (profile, sign out). No
// custom team UI. Switching or creating a workspace opens the home page of that workspace; leaving or deleting the
// active one goes through /welcome, which finds or makes the next workspace and deletes what a deleted one held (C4).

export function AccountMenu() {
  return (
    <div className="flex items-center gap-3">
      <OrganizationSwitcher
        hidePersonal
        afterSelectOrganizationUrl={HOME_PATH}
        afterCreateOrganizationUrl={HOME_PATH}
        afterLeaveOrganizationUrl={WELCOME_PATH}
      />
      <UserButton />
    </div>
  );
}

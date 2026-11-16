import { join } from 'node:path';

import * as rows from '@shipreel/db';
import type { DbHandle } from '@shipreel/db';
import { DEV_IDENTITY, loadMember, openPglite, workspaces } from '@shipreel/db';
import { afterEach, describe, expect, it } from 'vitest';

import { LOCAL_IDENTITY, workspaceRoot } from './local';
import type { Directory, DirectoryUser, IdentityDeps, WelcomeDeps } from './workspace';
import {
  AuthError,
  firstWorkspaceName,
  resolveIdentity,
  roleOf,
  SYNC_TTL_MS,
  welcome,
} from './workspace';

// Who is acting (S7-W5) on PGlite with a fake Clerk directory: a session becomes an identity and the workspace and
// member rows follow Clerk; a new user gets "<first name>'s workspace" as its owner, an invited user the workspace
// they were invited to; a workspace Clerk no longer has is deleted when one of its members next comes by.

const open: DbHandle[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((handle) => handle.close()));
});

async function fresh(): Promise<DbHandle> {
  const handle = openPglite();
  open.push(handle);
  await handle.migrate();
  return handle;
}

/** Clerk, as far as this app asks it. */
function fakeClerk(users: Record<string, DirectoryUser>) {
  const organizations = new Map<string, { id: string; name: string }>();
  const memberships: { userId: string; organizationId: string; role: string }[] = [];
  let next = 0;
  const calls = { organization: 0, created: [] as string[] };
  const directory: Directory = {
    organization(id) {
      calls.organization += 1;
      return Promise.resolve(organizations.get(id));
    },
    user(id) {
      const user = users[id];
      return user === undefined
        ? Promise.reject(new Error(`no user ${id}`))
        : Promise.resolve(user);
    },
    memberships(userId) {
      return Promise.resolve(memberships.filter((membership) => membership.userId === userId));
    },
    createOrganization(name, createdBy) {
      next += 1;
      const organization = { id: `org_${String(next)}`, name };
      organizations.set(organization.id, organization);
      memberships.push({ userId: createdBy, organizationId: organization.id, role: 'org:admin' });
      calls.created.push(name);
      return Promise.resolve(organization);
    },
  };
  return {
    directory,
    organizations,
    memberships,
    calls,
    /** An organization made elsewhere (the Clerk dashboard, an invitation). */
    add(id: string, name: string, members: Record<string, string>) {
      organizations.set(id, { id, name });
      for (const [userId, role] of Object.entries(members)) {
        memberships.push({ userId, organizationId: id, role });
      }
    },
    remove(id: string) {
      organizations.delete(id);
      for (let i = memberships.length - 1; i >= 0; i -= 1) {
        if (memberships[i]?.organizationId === id) {
          memberships.splice(i, 1);
        }
      }
    },
  };
}

const USERS = {
  user_ada: { firstName: 'Ada', email: 'ada@example.com' },
  user_bo: { email: 'bo.li@example.com' },
};

describe('the local dev workspace', () => {
  it('is the seed of packages/db, and keeps the flat kits folder', () => {
    expect(LOCAL_IDENTITY).toEqual(DEV_IDENTITY);
    expect(workspaceRoot('/out', LOCAL_IDENTITY.workspaceId)).toBe('/out');
    expect(workspaceRoot('/out', 'org_1')).toBe(join('/out', 'workspaces', 'org_1'));
    expect(() => workspaceRoot('/out', '../org_1')).toThrow('Not a workspace id');
  });
});

describe('resolveIdentity', () => {
  async function setup() {
    const handle = await fresh();
    const clerk = fakeClerk(USERS);
    clerk.add('org_a', 'Analytical Engines', { user_ada: 'org:admin', user_bo: 'org:member' });
    let now = 1_000_000;
    const deps: IdentityDeps = {
      db: handle.db,
      rows,
      directory: clerk.directory,
      seen: new Map(),
      now: () => now,
    };
    return {
      handle,
      clerk,
      deps,
      later: (ms: number) => {
        now += ms;
      },
    };
  }

  it('refuses a request with no user (401) or no active workspace (403)', async () => {
    const { deps } = await setup();
    await expect(resolveIdentity({ userId: null }, deps)).rejects.toMatchObject({
      status: 401,
      problem: 'signed_out',
    });
    await expect(resolveIdentity({ userId: 'user_ada', orgId: null }, deps)).rejects.toMatchObject({
      status: 403,
      problem: 'no_workspace',
    });
    // A workspace Clerk no longer has is no workspace.
    await expect(
      resolveIdentity({ userId: 'user_ada', orgId: 'org_gone', orgRole: 'org:admin' }, deps),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it("writes the workspace and the member from Clerk: Clerk's admin is the owner, anyone else a member", async () => {
    const { handle, deps } = await setup();
    const ada = await resolveIdentity(
      { userId: 'user_ada', orgId: 'org_a', orgRole: 'org:admin' },
      deps,
    );
    const bo = await resolveIdentity(
      { userId: 'user_bo', orgId: 'org_a', orgRole: 'org:member' },
      deps,
    );
    expect(ada.role).toBe('owner');
    expect(bo.role).toBe('member');
    expect(ada.identity.workspaceId).toBe('org_a');
    expect(bo.identity).not.toEqual(ada.identity);
    expect(await handle.db.select().from(workspaces)).toMatchObject([
      { id: 'org_a', name: 'Analytical Engines' },
    ]);
    expect(await loadMember(handle.db, 'org_a', 'user_ada')).toMatchObject({
      id: ada.identity.memberId,
      email: 'ada@example.com',
      role: 'owner',
    });
    expect(await loadMember(handle.db, 'org_a', 'user_bo')).toMatchObject({ role: 'member' });
    expect(roleOf('org:admin')).toBe('owner');
    expect([roleOf('org:member'), roleOf('org:billing'), roleOf(null), roleOf(undefined)]).toEqual([
      'member',
      'member',
      'member',
      'member',
    ]);
  });

  it('asks Clerk again only after a while, and at once when the role changed', async () => {
    const { handle, clerk, deps, later } = await setup();
    const session = { userId: 'user_bo', orgId: 'org_a', orgRole: 'org:member' };
    await resolveIdentity(session, deps);
    await resolveIdentity(session, deps);
    expect(clerk.calls.organization).toBe(1);

    // Promoted in Clerk: the session says so, and the row follows on the next request.
    const promoted = await resolveIdentity({ ...session, orgRole: 'org:admin' }, deps);
    expect(promoted.role).toBe('owner');
    expect(await loadMember(handle.db, 'org_a', 'user_bo')).toMatchObject({ role: 'owner' });

    // Renamed in Clerk: the row follows once the last sync is old.
    clerk.organizations.set('org_a', { id: 'org_a', name: 'Engines Ltd' });
    await resolveIdentity(session, deps);
    expect((await handle.db.select().from(workspaces))[0]?.name).toBe('Analytical Engines');
    later(SYNC_TTL_MS + 1);
    await resolveIdentity(session, deps);
    expect((await handle.db.select().from(workspaces))[0]?.name).toBe('Engines Ltd');
  });

  it('deletes the data of a workspace Clerk no longer has when one of its members next acts', async () => {
    const { clerk, deps } = await setup();
    clerk.add('org_b', 'Second', { user_ada: 'org:admin' });
    await resolveIdentity({ userId: 'user_ada', orgId: 'org_b', orgRole: 'org:admin' }, deps);
    clerk.remove('org_b');
    const deleted: string[] = [];
    let settled: (() => void) | undefined;
    const swept = new Promise<void>((resolve) => {
      settled = resolve;
    });
    await resolveIdentity(
      { userId: 'user_ada', orgId: 'org_a', orgRole: 'org:admin' },
      {
        ...deps,
        deleteWorkspace: (id) => {
          deleted.push(id);
          settled?.();
          return Promise.resolve();
        },
      },
    );
    await swept;
    expect(deleted).toEqual(['org_b']);
  });
});

describe('welcome', () => {
  async function setup() {
    const handle = await fresh();
    const clerk = fakeClerk(USERS);
    const deleted: string[] = [];
    const deps: WelcomeDeps = {
      db: handle.db,
      rows,
      directory: clerk.directory,
      deleteWorkspace: async (id) => {
        deleted.push(id);
        await rows.deleteWorkspaceRows(handle.db, id);
      },
      running: new Map(),
    };
    return { handle, clerk, deps, deleted };
  }

  it('gives a new user "<first name>\'s workspace" and makes them its owner', async () => {
    const { handle, clerk, deps } = await setup();
    const outcome = await welcome('user_ada', null, deps);
    expect(outcome).toEqual({ organizationId: 'org_1', created: true, deleted: [] });
    expect(clerk.organizations.get('org_1')?.name).toBe("Ada's workspace");
    expect(clerk.memberships).toEqual([
      { userId: 'user_ada', organizationId: 'org_1', role: 'org:admin' },
    ]);
    expect(await loadMember(handle.db, 'org_1', 'user_ada')).toMatchObject({ role: 'owner' });
    // Coming back makes no second workspace.
    expect(await welcome('user_ada', 'org_1', deps)).toEqual({
      organizationId: 'org_1',
      created: false,
      deleted: [],
    });
    expect(clerk.calls.created).toEqual(["Ada's workspace"]);
  });

  it('names the workspace after the email when the user has no first name', () => {
    expect(firstWorkspaceName({ email: 'bo.li@example.com' })).toBe("bo.li's workspace");
    expect(firstWorkspaceName({ firstName: '  ', email: 'bo.li@example.com' })).toBe(
      "bo.li's workspace",
    );
    expect(firstWorkspaceName({ email: '' })).toBe('My workspace');
  });

  it('two tabs at once make one workspace', async () => {
    const { clerk, deps } = await setup();
    const [a, b] = await Promise.all([
      welcome('user_ada', null, deps),
      welcome('user_ada', null, deps),
    ]);
    expect(a).toEqual(b);
    expect(clerk.calls.created).toHaveLength(1);
  });

  it('an invited user lands in the workspace they were invited to, and gets none of their own', async () => {
    const { clerk, deps } = await setup();
    await welcome('user_ada', null, deps);
    clerk.memberships.push({ userId: 'user_bo', organizationId: 'org_1', role: 'org:member' });
    expect(await welcome('user_bo', null, deps)).toEqual({
      organizationId: 'org_1',
      created: false,
      deleted: [],
    });
    expect(clerk.calls.created).toEqual(["Ada's workspace"]);
  });

  it('keeps the active workspace when the user still belongs to it', async () => {
    const { clerk, deps } = await setup();
    clerk.add('org_x', 'X', { user_ada: 'org:member' });
    clerk.add('org_y', 'Y', { user_ada: 'org:admin' });
    expect((await welcome('user_ada', 'org_y', deps)).organizationId).toBe('org_y');
    expect((await welcome('user_ada', 'org_elsewhere', deps)).organizationId).toBe('org_x');
  });

  it('deletes a workspace Clerk no longer has, drops a membership that ended, and gives a user left with none a new one', async () => {
    const { handle, clerk, deps, deleted } = await setup();
    await welcome('user_ada', null, deps);
    clerk.add('org_team', 'Team', { user_ada: 'org:member', user_bo: 'org:admin' });
    await rows.syncWorkspace(handle.db, { id: 'org_team', name: 'Team' });
    await rows.syncMember(handle.db, {
      workspaceId: 'org_team',
      userId: 'user_ada',
      email: 'ada@example.com',
      role: 'member',
    });

    // Ada deleted her own workspace in Clerk and was removed from the team.
    clerk.remove('org_1');
    clerk.memberships.splice(
      clerk.memberships.findIndex((membership) => membership.userId === 'user_ada'),
      1,
    );
    const outcome = await welcome('user_ada', 'org_1', deps);
    expect(deleted).toEqual(['org_1']);
    expect(outcome).toEqual({ organizationId: 'org_2', created: true, deleted: ['org_1'] });
    // The team is still Bo's: only Ada's member row went.
    expect(await loadMember(handle.db, 'org_team', 'user_ada')).toBeUndefined();
    expect((await handle.db.select().from(workspaces)).map((row) => row.id).sort()).toEqual([
      'org_2',
      'org_team',
    ]);
  });
});

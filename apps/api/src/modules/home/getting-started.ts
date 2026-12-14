import type { GettingStartedStep, GettingStartedUsedStep, HomeGettingStartedResponse } from "@kanera/shared/dto";
import { GETTING_STARTED_STEPS } from "@kanera/shared/dto";
import {
  boards,
  users,
  workspaceMembers,
  workspaces,
} from "@kanera/shared/schema";
import { and, asc, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { AuthClaims } from "../../auth/plugin.js";
import { db } from "../../db.js";
import { loadAccessibleBoards } from "../../lib/accessible-boards.js";
import { isClientAdminRole } from "../../lib/client-membership.js";
import { getWebPushPublicConfig } from "../../lib/web-push.js";

/** Account age after which the checklist no longer shows. */
const GETTING_STARTED_MAX_AGE_DAYS = 35;

/** The steps that only an organisation admin can act on: inviting, adding boards, automations. */
const ADMIN_STEPS: ReadonlySet<GettingStartedStep> = new Set(["inviteTeam", "secondBoard", "createAutomation"]);

type GettingStartedFlagsRow = {
  createCard: boolean;
  assignCard: boolean;
  comment: boolean;
  mention: boolean;
  addDependency: boolean;
  completeCard: boolean;
  setStartDate: boolean;
  scratchpad: boolean;
  savedNote: boolean;
  inviteTeam: boolean;
  secondBoard: boolean;
  createAutomation: boolean;
  connectAgent: boolean;
  useAgent: boolean;
  pushDone: boolean;
};

/**
 * Derives the home checklist from the rows each step creates, so a step ticks itself off however
 * it was done (web, CLI, MCP, another device) and nothing can drift out of sync.
 *
 * The basics and the "work faster" and notes steps are per user: they teach each person the core
 * loop, so a teammate's cards do not tick them off. Steps that leave no row behind (palette, filter,
 * Work done, quick edit, the Timeline and the Table view's grouping, totals and Excel export) are
 * stamped by the web on first use, in `user.getting_started_used`. Team steps (invite, second board,
 * automation) are organisation-wide on purpose: an admin who joins an organisation that already has
 * a team, boards and automations has nothing to do there, and the automation table records no
 * creator to narrow it by. Agent and push steps are per user, because each person connects their
 * own agent and devices.
 *
 * All boolean step checks execute in a single `SELECT EXISTS(...)` round trip instead of ~20
 * concurrent pool queries, keeping connection-pool demand tiny on Home loads.
 */
export async function loadGettingStarted(auth: AuthClaims): Promise<HomeGettingStartedResponse> {
  const [user] = await db
    .select({
      hiddenAt: users.gettingStartedHiddenAt,
      dismissedAt: users.gettingStartedDismissedAt,
      used: users.gettingStartedUsed,
      showScratchpad: users.showScratchpad,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, auth.sub))
    .limit(1);
  // Closed is closed: skip every other read rather than computing steps nobody will see.
  // Someone who has used Kanera for over GETTING_STARTED_MAX_AGE_DAYS has found their way around;
  // the checklist retires itself for them as if closed, on home and in the account menu alike.
  const retired = user ? Date.now() - user.createdAt.getTime() > GETTING_STARTED_MAX_AGE_DAYS * 86_400_000 : false;
  if (!user || user.dismissedAt || retired) return { dismissed: true, hidden: false, steps: [], teamTarget: null, notesWorkspaceId: null, timelineBoardId: null };

  const admin = isClientAdminRole(auth.role);
  const [flags, pushConfig, teamTarget, notesWorkspaceId, planning] = await Promise.all([
    loadGettingStartedFlags(auth, admin, user.showScratchpad),
    getWebPushPublicConfig(auth.cid),
    admin ? loadTeamTarget(auth.cid) : Promise.resolve(null),
    loadNotesWorkspace(auth),
    loadPlanningTargets(auth),
  ]);

  const used = (key: GettingStartedUsedStep) => Boolean(user.used[key]);
  const done: Record<GettingStartedStep, boolean> = {
    createCard: flags.createCard,
    assignCard: flags.assignCard,
    comment: flags.comment,
    mention: flags.mention,
    addDependency: flags.addDependency,
    completeCard: flags.completeCard,
    quickEdit: used("quickEdit"),
    useFilter: used("useFilter"),
    commandPalette: used("commandPalette"),
    viewWorkDone: used("viewWorkDone"),
    groupTable: used("groupTable"),
    totalColumn: used("totalColumn"),
    exportExcel: used("exportExcel"),
    setStartDate: flags.setStartDate,
    viewTimeline: used("viewTimeline"),
    scratchpad: flags.scratchpad,
    saveNote: flags.savedNote,
    inviteTeam: flags.inviteTeam,
    secondBoard: flags.secondBoard,
    createAutomation: flags.createAutomation,
    enablePush: flags.pushDone,
    // An agent that has made changes was connected, even if its grant or key is gone since.
    connectAgent: flags.connectAgent || flags.useAgent,
    useAgent: flags.useAgent,
  };
  const available: Partial<Record<GettingStartedStep, boolean>> = {
    enablePush: pushConfig.enabled && Boolean(pushConfig.publicKey),
    scratchpad: user.showScratchpad,
    saveNote: notesWorkspaceId !== null || flags.savedNote,
    addDependency: planning.dependencies,
    setStartDate: planning.timelineBoardId !== null,
    viewTimeline: planning.timelineBoardId !== null,
  };
  // A step the viewer cannot take is left out rather than shown undone: admin steps for members,
  // push where it cannot be delivered, the scratchpad when it is switched off in Preferences, and
  // notes when no workspace they can open has notes switched on. A note already saved still counts.
  // Dependencies and the Timeline follow their workspace switches strictly: a feature the team has
  // turned off everywhere the viewer works is not something to teach, done or not.
  const steps = GETTING_STARTED_STEPS
    .filter((key) => (admin || !ADMIN_STEPS.has(key)) && available[key] !== false)
    .map((key) => ({ key, done: done[key] }));
  // Hidden still computes the steps: the account menu shows the same progress as home did.
  return { dismissed: false, hidden: user.hiddenAt !== null, steps, teamTarget, notesWorkspaceId, timelineBoardId: planning.timelineBoardId };
}

/**
 * Card, assignment, comment and completion steps read the activity log, because the rows themselves
 * cannot answer "did this person do it": cards have no creator index, assignments record no actor,
 * and comments are copied with their original author when a card is duplicated or mirrored. The log
 * is kept for ACTIVITY_EVENT_RETENTION_DAYS (two years by default), and these filters lead with the
 * (workspace_id, actor_id, …) columns of activity_events_coalesce_probe_idx. Automations log with
 * no actor, so they never tick a person's step.
 *
 * Template starter cards and seeded automations are written in the workspace's creation transaction
 * and Postgres stamps every row in one transaction with the same now(), so they share the workspace's
 * exact created_at. `created_at > workspace.created_at` keeps a new account from starting with
 * "Create your first card" or "Build an automation" already ticked.
 */
async function loadGettingStartedFlags(auth: AuthClaims, admin: boolean, showScratchpad: boolean): Promise<GettingStartedFlagsRow> {
  const { sub: userId, cid: clientId } = auth;
  const result = await db.execute<GettingStartedFlagsRow>(sql`
    select
      exists (
        select 1 from activity_event ae
        inner join workspace w on w.id = ae.workspace_id
        where w.client_id = ${clientId}
          and ae.actor_id = ${userId}
          and ae.entity_type = 'card'
          and ae.action = 'created'
          and ae.created_at > w.created_at
      ) as "createCard",
      -- Yourself counts: a team of one still learns what an owner is for. Two ways in: an assignee
      -- change that left someone assigned, or a card this person created with assignees already set
      -- in the composer, which is logged as the card's creation rather than as an assignee change.
      exists (
        select 1 from activity_event ae
        inner join workspace w on w.id = ae.workspace_id
        where w.client_id = ${clientId}
          and ae.actor_id = ${userId}
          and ae.entity_type = 'card'
          and ae.created_at > w.created_at
          and (
            (ae.action = 'assignees:set' and jsonb_array_length(coalesce(ae.payload->'assigneeIds', '[]'::jsonb)) > 0)
            or (ae.action = 'created' and exists (select 1 from card_assignee ca where ca.card_id = ae.entity_id))
          )
      ) as "assignCard",
      exists (
        select 1 from activity_event ae
        inner join workspace w on w.id = ae.workspace_id
        where w.client_id = ${clientId}
          and ae.actor_id = ${userId}
          and ae.entity_type = 'comment'
          and ae.action = 'created'
          and ae.created_at > w.created_at
      ) as "comment",
      -- A mention in a comment this person wrote. Mentions record no writer of their own; the
      -- comment's author is it. Description mentions are left out because nothing records who typed them.
      exists (
        select 1 from card_mention cm
        inner join comment c on c.id = cm.comment_id
        inner join card ca on ca.id = c.card_id
        inner join workspace w on w.id = ca.workspace_id
        where c.author_id = ${userId}
          and c.author_kind = 'user'
          and w.client_id = ${clientId}
      ) as "mention",
      -- Relations carry their creator, and every kind (blocked by, blocking, related) teaches the same.
      exists (
        select 1 from card_relation cr
        inner join workspace w on w.id = cr.workspace_id
        where w.client_id = ${clientId}
          and cr.created_by_id = ${userId}
      ) as "addDependency",
      exists (
        select 1 from activity_event ae
        inner join workspace w on w.id = ae.workspace_id
        where w.client_id = ${clientId}
          and ae.actor_id = ${userId}
          and ae.entity_type = 'card'
          and ae.created_at > w.created_at
          -- The same predicate Work done uses for a completion (lib/work-done.ts): app routes log a
          -- coalesced completion:set, older and non-coalesced writers a plain completed.
          and (ae.action = 'completed' or (ae.action = 'completion:set' and ae.payload->>'toValue' = 'true'))
      ) as "completeCard",
      exists (
        select 1 from activity_event ae
        inner join workspace w on w.id = ae.workspace_id
        where w.client_id = ${clientId}
          and ae.actor_id = ${userId}
          and ae.entity_type = 'card'
          and ae.created_at > w.created_at
          -- A start date this person set, on a new card or an existing one; clearing one does not count.
          and ae.action in ('created', 'updated')
          and ae.payload->>'startDateLocalDate' is not null
      ) as "setStartDate",
      ${showScratchpad ? sql`exists (
        select 1 from scratchpad_note sn
        where sn.user_id = ${userId}
          and sn.client_id = ${clientId}
          -- Opening the panel or adding a blank page saves an empty row; only words on a page count.
          and (sn.content <> '' or sn.title <> '')
      )` : sql`false`} as "scratchpad",
      exists (
        select 1 from note n
        inner join workspace w on w.id = n.workspace_id
        where n.owner_id = ${userId}
          and w.client_id = ${clientId}
          -- New notes are inserted blank the moment they are created; a title or body makes one saved.
          and (n.content <> '' or n.title <> '')
      ) as "savedNote",
      -- Someone else is in the organisation, or an invitation went out. A live invite counts on its
      -- own: the step is "invite", and the person may not have accepted yet. Guest board invitations
      -- count too, since bringing a client onto a board is how some teams start.
      ${admin ? sql`(
        exists (
          select 1 from client_member cm
          where cm.client_id = ${clientId}
            and cm.user_id <> ${userId}
            and cm.suspended_at is null
            and cm.removed_at is null
        )
        or exists (
          select 1 from invite_token it
          where it.client_id = ${clientId} and it.revoked_at is null
        )
        or exists (
          select 1 from board_invitation bi
          where bi.client_id = ${clientId} and bi.revoked_at is null
        )
      )` : sql`false`} as "inviteTeam",
      -- Workspace and standalone boards alike; both are a second place to work.
      ${admin ? sql`(
        select count(*) >= 2 from (
          select 1 from board b
          inner join workspace w on w.id = b.workspace_id
          where w.client_id = ${clientId}
            and w.archived_at is null
            and b.archived_at is null
          limit 2
        ) two_boards
      )` : sql`false`} as "secondBoard",
      -- An automation someone built, not one a template seeded (see the created_at note above).
      -- Disabled automations still count: the step teaches building one, not leaving it switched on.
      ${admin ? sql`exists (
        select 1 from automation a
        inner join workspace w on w.id = a.workspace_id
        where w.client_id = ${clientId}
          and w.archived_at is null
          and a.archived_at is null
          and a.created_at > w.created_at
      )` : sql`false`} as "createAutomation",
      -- An interactive agent connection (MCP or CLI sign-in) or an API key this user created in this
      -- organisation. Creation is enough; requiring a first call would leave the step open for
      -- someone who set the key up and has not run the agent yet, with nothing left to do on the web.
      (
        exists (
          select 1 from oauth_grant og
          where og.user_id = ${userId}
            and og.org_client_id = ${clientId}
            and og.revoked_at is null
        )
        or exists (
          select 1 from workspace_api_key wak
          left join workspace w on w.id = wak.workspace_id
          where wak.created_by_id = ${userId}
            and wak.revoked_at is null
            and (
              (wak.kind = 'personal' and wak.client_id = ${clientId})
              or (wak.kind = 'workspace' and w.client_id = ${clientId})
            )
        )
      ) as "connectAgent",
      -- A change an agent made for this person: through an interactive grant (actorKind "agent") or
      -- one of their API keys ("apiKey"); both keep actorId as the person. Any write counts, whatever
      -- the entity: the step teaches handing work over, not one tool. Reads leave no row, so asking an
      -- agent to only read a board leaves the step open; the step's copy asks for a change for that reason.
      exists (
        select 1 from activity_event ae
        inner join workspace w on w.id = ae.workspace_id
        where w.client_id = ${clientId}
          and ae.actor_id = ${userId}
          and ae.actor_kind in ('agent', 'apiKey')
      ) as "useAgent",
      -- Done means the account toggle is on and at least one device still holds a working
      -- subscription: the same two things the settings toggle writes. Whether push is offered at all
      -- (a VAPID key, and the organisation has not switched push off) is decided by the caller.
      (
        exists (
          select 1 from notification_settings ns
          where ns.user_id = ${userId} and ns.push_enabled = true
        )
        and exists (
          select 1 from push_subscription ps
          where ps.user_id = ${userId} and ps.disabled_at is null
        )
      ) as "pushDone"
  `);
  const row = result.rows[0];
  if (!row) {
    return {
      createCard: false, assignCard: false, comment: false, mention: false, addDependency: false,
      completeCard: false, setStartDate: false, scratchpad: false, savedNote: false, inviteTeam: false,
      secondBoard: false, createAutomation: false, connectAgent: false, useAgent: false, pushDone: false,
    };
  }
  return row;
}

/**
 * Whether the viewer can open a board in the active organisation with dependencies on, and the
 * first such board (sidebar order) with start dates and the Timeline on, where the planning steps
 * send them. Read from the same access list as every board read, so a board guest counts too.
 */
async function loadPlanningTargets(auth: AuthClaims): Promise<{ dependencies: boolean; timelineBoardId: string | null }> {
  const accessible = (await loadAccessibleBoards(auth)).filter((board) => board.clientId === auth.cid);
  return {
    dependencies: accessible.some((board) => board.dependenciesEnabled),
    timelineBoardId: accessible.find((board) => board.timelineEnabled)?.id ?? null,
  };
}

/** The one-way stamps keep their first timestamp on a repeated call; hidden is a plain toggle. */
export async function updateGettingStarted(
  userId: string,
  body: { dismissed?: true; hidden?: boolean; used?: GettingStartedUsedStep },
): Promise<void> {
  const set: { gettingStartedHiddenAt?: SQL | null; gettingStartedDismissedAt?: SQL; gettingStartedUsed?: SQL } = {};
  if (body.hidden !== undefined) set.gettingStartedHiddenAt = body.hidden ? sql`coalesce(${users.gettingStartedHiddenAt}, now())` : null;
  if (body.dismissed) set.gettingStartedDismissedAt = sql`coalesce(${users.gettingStartedDismissedAt}, now())`;
  if (body.used) {
    // jsonb `||` keeps the right-hand value, so re-reading the existing stamp keeps the first one.
    set.gettingStartedUsed = sql`${users.gettingStartedUsed} || jsonb_build_object(${body.used}::text, coalesce(${users.gettingStartedUsed}->${body.used}::text, to_jsonb(now())))`;
  }
  if (Object.keys(set).length === 0) return;
  await db.update(users).set(set).where(eq(users.id, userId));
}

/**
 * The oldest workspace with notes switched on that the viewer can open (admins can open every
 * workspace; members through their workspace membership). Where the notes step sends people.
 */
async function loadNotesWorkspace(auth: AuthClaims): Promise<string | null> {
  const member = isClientAdminRole(auth.role)
    ? undefined
    : sql`exists (select 1 from ${workspaceMembers} where ${workspaceMembers.workspaceId} = ${workspaces.id} and ${workspaceMembers.userId} = ${auth.sub})`;
  const [row] = await db.select({ id: workspaces.id })
    .from(workspaces)
    .where(and(
      eq(workspaces.clientId, auth.cid),
      isNull(workspaces.archivedAt),
      eq(workspaces.notesEnabled, true),
      ne(workspaces.kind, "board"),
      member,
    ))
    .orderBy(asc(workspaces.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/** Standard workspaces sort first; within a kind, the oldest is the one the team set up first. */
async function loadTeamTarget(clientId: string): Promise<HomeGettingStartedResponse["teamTarget"]> {
  const [row] = await db
    .select({ workspaceId: workspaces.id, kind: workspaces.kind, boardId: boards.id })
    .from(workspaces)
    .leftJoin(boards, and(eq(boards.workspaceId, workspaces.id), isNull(boards.archivedAt)))
    .where(and(eq(workspaces.clientId, clientId), isNull(workspaces.archivedAt)))
    .orderBy(sql`${workspaces.kind} = 'board'`, asc(workspaces.createdAt), asc(boards.createdAt))
    .limit(1);
  if (!row) return null;
  if (row.kind !== "board") return { workspaceId: row.workspaceId };
  return row.boardId ? { boardId: row.boardId } : null;
}

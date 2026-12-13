import { createCardApi, json as result } from "./support/helpers";
import { users, webOrigin } from "./support/env";
import { expect, test } from "./support/fixtures";
import { expectBoardLoaded, openCard } from "./support/ui";

test("linked-item batching preserves assigned-only guests, personal notes and immediate revocation", async ({ testWorkspace, page, signIn, apiAs, pageAs, uniqueName }, testInfo) => {
  await signIn(page, "amelia");
  const owner = await apiAs("amelia");
  const guest = await apiAs("maya");
  const maya = await result<{ id: string }>(await guest.get("/api/me"));
  const { boardId, boardName } = testWorkspace;
  await result(await owner.post(`/api/workspaces/${testWorkspace.id}/guests/invitations`, { data: { boardId, email: users.maya.email, role: "editor", assignedItemsOnly: true } }));
  const createCard = (title: string, assigned: boolean) => createCardApi(owner, boardId, testWorkspace.lists.get("Backlog")!, uniqueName(title), {
    assigneeIds: assigned ? [maya.id] : [],
  });
  const source = await createCard("Linked source", true);
  const visible = await createCard("Visible linked card", true);
  const checklistOnly = await createCard("Checklist linked card", false);
  const hidden = await createCard("Hidden linked card", false);
  await result(await owner.post(`/api/cards/${checklistOnly.id}/checklists`, { data: { title: "Guest ownership", items: [{ text: "Guest item", assigneeId: maya.id }] } }));
  const teamNote = await result<{ id: string; title: string }>(await owner.post(`/api/boards/${boardId}/notes`, { data: { scope: "team", title: uniqueName("Team link note") } }));
  const privateNote = await result<{ id: string; title: string }>(await owner.post(`/api/boards/${boardId}/notes`, { data: { scope: "personal", title: uniqueName("Private link note") } }));
  const urls = [visible, checklistOnly, hidden].map((card) => `${webOrigin}/o/${card.organisationKey}/c/${card.key}`);
  urls.push(...[teamNote, privateNote].map((note) => `${webOrigin}/b/${boardId}?view=notes&noteId=${note.id}`));
  await result(await owner.patch(`/api/cards/${source.id}`, { data: { description: urls.join("\n\n") } }));
  // Confirm all five links exist and let the source owner trigger legacy link repair first. A
  // guest-triggered repair can prune inaccessible targets, masking a broken read-access filter.
  const ownerLinked = await result<{ linkedNotes: { id: string }[] }>(await owner.get(`/api/cards/${source.id}/detail`));
  expect(ownerLinked.linkedNotes.map((row) => row.id).sort()).toEqual([visible.id, checklistOnly.id, hidden.id, teamNote.id, privateNote.id].sort());
  const linked = await result<{ linkedNotes: { id: string }[] }>(await guest.get(`/api/cards/${source.id}/detail`));
  expect(linked.linkedNotes.map((row) => row.id).sort()).toEqual([visible.id, checklistOnly.id, teamNote.id].sort());
  const viewer = await pageAs("maya");
  await viewer.goto(`/b/${boardId}`);
  await expectBoardLoaded(viewer, boardName);
  const dialog = await openCard(viewer, source.title);
  const linkedItems = dialog.locator(".linked-note-item");
  await expect(linkedItems).toHaveCount(3);
  // A count alone could pass with one allowed card replaced by one forbidden card. Check exactly
  // the assigned card, checklist-only card and team note, and their actual navigation targets.
  for (const card of [visible, checklistOnly]) {
    await expect(linkedItems.filter({ hasText: card.title })).toHaveAttribute("href", `/o/${card.organisationKey}/c/${card.key}`);
  }
  const teamNoteLink = linkedItems.filter({ hasText: teamNote.title });
  await expect(teamNoteLink).toHaveAttribute("href", /\S/);
  const teamNoteUrl = new URL((await teamNoteLink.getAttribute("href"))!, webOrigin);
  expect(teamNoteUrl.pathname).toBe(`/b/${boardId}`);
  expect(teamNoteUrl.searchParams.get("view")).toBe("notes");
  expect(teamNoteUrl.searchParams.get("noteId")).toBe(teamNote.id);
  await expect(linkedItems.filter({ hasText: hidden.title })).toHaveCount(0);
  await expect(linkedItems.filter({ hasText: privateNote.title })).toHaveCount(0);
  await viewer.screenshot({ path: testInfo.outputPath("restricted-linked-items.png") });
  await result(await owner.patch(`/api/boards/${boardId}/members/${maya.id}`, { data: { role: "editor", assignedItemsOnly: false } }));
  const expanded = await result<{ linkedNotes: { id: string }[] }>(await guest.get(`/api/cards/${source.id}/detail`));
  expect(expanded.linkedNotes.map((row) => row.id).sort()).toEqual([visible.id, checklistOnly.id, hidden.id, teamNote.id].sort());
  expect((await owner.delete(`/api/workspaces/${testWorkspace.id}/guests/${boardId}/${maya.id}`)).status()).toBe(200);
  expect((await guest.get(`/api/cards/${source.id}/detail`)).status()).toBe(403);
  await testInfo.attach("linked-permission-boundaries.json", { body: JSON.stringify({ source, ownerLinked, linked, expanded }, null, 2), contentType: "application/json" });
});

test("Global Work inactivity includes child-entity activity", async ({ testWorkspace, page, signIn, apiAs, uniqueName }, testInfo) => {
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const { boardId } = testWorkspace;
  const makeCard = (title: string) => createCardApi(api, boardId, testWorkspace.lists.get("Backlog")!, uniqueName(title));
  const active = await makeCard("Comment activity");
  const quiet = await makeCard("Quiet activity");
  const cutoff = new Date(Date.now() + 10).toISOString();
  await expect.poll(() => Date.now()).toBeGreaterThan(Date.parse(cutoff));
  const comment = await result<{ id: string }>(await api.post(`/api/cards/${active.id}/comments`, { data: { body: "A new comment counts as card activity." } }));
  // Unlike inactiveOnly (the card's updatedAt clock), lastActivityBefore reads audit entities.
  // A direct-card-only optimization would lose this comment's payload.cardId and include active.
  const query = await result<{ cards: { id: string }[]; totals: { cards: number } }>(await api.post("/api/work/cards/query", { data: { lens: "portfolio", scope: { allAccessible: false, boardIds: [boardId] }, filters: { lastActivityBefore: cutoff, completion: "all" } } }));
  expect(query.cards.map((card) => card.id)).toEqual([quiet.id]);
  expect(query.totals.cards).toBe(1);
  await testInfo.attach("indexed-activity-results.json", { body: JSON.stringify({ cutoff, active, quiet, comment, query }, null, 2), contentType: "application/json" });
});

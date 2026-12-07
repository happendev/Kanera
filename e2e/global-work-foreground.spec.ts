import { test, expect } from "./support/fixtures";
import { SocketLink } from "./support/socket";

for (const lens of ["my", "team"] as const) {
  test(`${lens} cards recovers changes made while the realtime socket was down`, async ({ page, context, signIn, apiAs, testWorkspace, uniqueName }) => {
    const api = await apiAs("amelia");
    // Team Cards excludes the viewer; use a real teammate assignment for that lens.
    const assigneeApi = await apiAs(lens === "team" ? "priya" : "amelia");
    const assigneeResponse = await assigneeApi.get("/api/me");
    expect(assigneeResponse.ok()).toBe(true);
    const assignee = await assigneeResponse.json() as { id: string };
    const title = uniqueName("Foreground work");
    const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")!}/cards`, {
      data: { title, assigneeIds: [assignee.id] },
    });
    expect(created.ok()).toBe(true);
    const card = await created.json() as { id: string };
    const socket = await SocketLink.install(context);
    await signIn(page, "amelia", `/${lens}-cards`);
    const cardTitle = (value: string) => page.getByText(value, { exact: true }).first();
    await expect(cardTitle(title)).toBeVisible();
    // A live edit proves the realtime subscription is up before it is cut.
    const liveTitle = `${title} live`;
    expect((await api.patch(`/api/cards/${card.id}`, { data: { title: liveTitle } })).ok()).toBe(true);
    await expect(cardTitle(liveTitle)).toBeVisible();

    // An edit made while realtime is down must reach the open page once the socket returns.
    await socket.cut();
    await expect.poll(() => socket.refusedAttempts).toBeGreaterThan(0);
    const reconnectedTitle = `${title} recovered`;
    expect((await api.patch(`/api/cards/${card.id}`, { data: { title: reconnectedTitle } })).ok()).toBe(true);
    socket.restore();
    // Refused reconnects can leave recovery to the client's 15 s reconnect watchdog.
    await expect(cardTitle(reconnectedTitle)).toBeVisible({ timeout: 30_000 });
  });
}

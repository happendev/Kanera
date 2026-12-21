import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { WireBoardMemberUser } from "@kanera/shared/events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { loadCodeHighlighter } from "../../shared/code-highlight";
import { DescriptionViewerComponent } from "./description-viewer.component";

describe("DescriptionViewerComponent mentions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(value: string, api?: Partial<ApiClient>, workspaceId?: string, mentionMembers: WireBoardMemberUser[] = []) {
    TestBed.configureTestingModule({
      imports: [DescriptionViewerComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api ?? { post: vi.fn(async () => ({ links: {} })) } },
      ],
    });
    const fixture = TestBed.createComponent(DescriptionViewerComponent);
    fixture.componentRef.setInput("value", value);
    fixture.componentRef.setInput("mentionMembers", mentionMembers);
    if (workspaceId !== undefined) fixture.componentRef.setInput("workspaceId", workspaceId);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return {
      el: fixture.nativeElement as HTMLElement,
      fixture,
    };
  }

  it("trims blank paragraphs around comments stored before the API trimmed them", async () => {
    const padded = "&nbsp;\n\ngreat to hear!\n\n&nbsp;\n\n&nbsp;";
    // Descriptions keep their deliberate empty paragraphs.
    const description = await render(padded);
    expect(description.el.querySelectorAll("p")).toHaveLength(4);

    TestBed.resetTestingModule();
    const comment = await render(padded);
    comment.fixture.componentRef.setInput("trimBlank", true);
    comment.fixture.detectChanges();
    await comment.fixture.whenStable();
    const paragraphs = comment.el.querySelectorAll("p");
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]?.textContent).toBe("great to hear!");
  });

  it("sanitizes markup around mention labels", async () => {
    const { el } = await render("@[<img src=x onerror=alert(1)>](kanera-user:123e4567-e89b-12d3-a456-426614174000)");

    const mention = el.querySelector(".mention-chip") as HTMLElement | null;
    expect(mention?.textContent).toContain("@<img src=x onerror=alert(1)>");
    const images = mention?.querySelectorAll("img") ?? [];
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("src")).toContain("data:image/svg+xml");
  });

  it("renders a bare Kanera card URL as a pretty card link after resolution", async () => {
    const boardId = "123e4567-e89b-12d3-a456-426614174000";
    const cardId = "123e4567-e89b-12d3-a456-426614174001";
    const href = `/b/${boardId}/c/${cardId}`;
    const post = vi.fn(async () => ({
      links: {
        [href]: {
          kind: "card",
          title: "Prepare launch",
          boardName: "Launch",
          listName: "Todo",
          boardId,
          boardIcon: "rocket",
          boardIconColor: "blue",
          cardId,
          href,
        },
      },
    }));

    const { el } = await render(`See ${href}`, { post } as Partial<ApiClient>);

    expect(post).toHaveBeenCalledWith("/internal-links/resolve", { urls: [href] });
    const chip = el.querySelector(".internal-link-chip.is-card") as HTMLAnchorElement | null;
    expect(chip?.getAttribute("href")).toBe(href);
    expect(chip?.getAttribute("style")).toContain("--color-blue");
    expect(chip?.querySelector("i")?.className).toContain("ti-rocket");
    expect(chip?.textContent).toContain("Prepare launch");
    expect(chip?.querySelector(".internal-link-hint")?.textContent).toBe("Launch - Todo");
  });

  it("asks about each link once even when the server answers under a different key", async () => {
    const boardId = "123e4567-e89b-12d3-a456-426614174000";
    const cardId = "123e4567-e89b-12d3-a456-426614174001";
    const href = `/b/${boardId}/c/${cardId}`;
    // The server canonicalises the URL, so the requested key never appears as resolved. Each write
    // used to re-trigger the tracked effect, which re-posted the still-"missing" URL indefinitely.
    let calls = 0;
    const post = vi.fn(async (_path: string, _body: unknown) => {
      calls += 1;
      return { links: { [`https://board.example.test${href}?v=${calls}`]: { kind: "card", title: "Other", href } } };
    });

    const { fixture } = await render(`See ${href} and ${href}`, { post } as Partial<ApiClient>);
    for (let i = 0; i < 5; i += 1) {
      await fixture.whenStable();
      fixture.detectChanges();
      await Promise.resolve();
    }

    expect(post.mock.calls.filter(([path]) => path === "/internal-links/resolve")).toHaveLength(1);
  });

  it("renders a bare GitHub pull request URL as a resolved GitHub card", async () => {
    const href = "https://github.com/acme/kanera/pull/42";
    const post = vi.fn(async (path: string) => {
      if (path === "/github-links/resolve") {
        return {
          links: {
            [href]: {
              kind: "pull",
              owner: "acme",
              repo: "kanera",
              fullName: "acme/kanera",
              number: 42,
              title: "Add private previews",
              state: "open",
              changedFiles: 7,
              additions: 936,
              deletions: 877,
              href,
            },
          },
        };
      }
      return { links: {} };
    });

    const { el } = await render(`See ${href}`, { post } as Partial<ApiClient>);

    expect(post).toHaveBeenCalledWith("/github-links/resolve", { urls: [href], workspaceId: undefined });
    expect(post).not.toHaveBeenCalledWith("/internal-links/resolve", expect.objectContaining({ urls: [href] }));
    const card = el.querySelector(".github-link-card.is-pull") as HTMLAnchorElement | null;
    expect(card?.getAttribute("href")).toBe(href);
    expect(card?.querySelector(".github-link-brand-icon")?.className).toContain("ti-brand-github");
    expect(card?.querySelector(".github-link-card-meta i")?.className).toContain("ti-git-pull-request");
    expect(card?.textContent).toContain("PR #42: Add private previews");
    expect(card?.textContent).toContain("acme/kanera");
    expect(card?.textContent).toContain("open");
    expect(card?.textContent).toContain("Changed files");
    expect(card?.textContent).toContain("7");
    expect(card?.textContent).toContain("+936");
    expect(card?.textContent).toContain("-877");
  });

  it("does not swallow trailing punctuation into bare GitHub links", async () => {
    const repoHref = "https://github.com/acme/kanera";
    const issueHref = "https://github.com/acme/kanera/issues/7";
    const releaseHref = "https://github.com/acme/kanera/releases/tag/v8.6.1";
    const post = vi.fn(async (path: string) => {
      if (path === "/github-links/resolve") {
        return {
          links: {
            [repoHref]: {
              kind: "repo",
              owner: "acme",
              repo: "kanera",
              fullName: "acme/kanera",
              title: "acme/kanera",
              description: null,
              private: false,
              href: repoHref,
            },
            [issueHref]: {
              kind: "issue",
              owner: "acme",
              repo: "kanera",
              fullName: "acme/kanera",
              number: 7,
              title: "Trim punctuation",
              state: "closed",
              href: issueHref,
            },
            [releaseHref]: {
              kind: "release",
              owner: "acme",
              repo: "kanera",
              fullName: "acme/kanera",
              tagName: "v8.6.1",
              title: "v8.6.1",
              state: "released",
              publishedAt: null,
              href: releaseHref,
            },
          },
        };
      }
      return { links: {} };
    });

    const { el } = await render(`Repo ${repoHref}. Issue ${issueHref}, release ${releaseHref}.`, { post } as Partial<ApiClient>);

    expect(post).toHaveBeenCalledWith("/github-links/resolve", { urls: [repoHref, issueHref, releaseHref], workspaceId: undefined });
    const cards = Array.from(el.querySelectorAll<HTMLAnchorElement>(".github-link-card"));
    expect(cards.map((card) => card.getAttribute("href"))).toEqual([repoHref, issueHref, releaseHref]);
    expect(el.textContent).toContain(".");
    expect(el.textContent).toContain(",");
  });

  it("passes workspace context when resolving GitHub links", async () => {
    const href = "https://github.com/acme/kanera/commit/123e4567e89b12d3a456426614174000000000";
    const post = vi.fn(async () => ({
      links: {
        [href]: {
          kind: "commit",
          owner: "acme",
          repo: "kanera",
          fullName: "acme/kanera",
          sha: "123e4567e89b12d3a456426614174000000000",
          shortSha: "123e456",
          title: "Tighten resolver",
          changedFiles: null,
          additions: null,
          deletions: null,
          href,
        },
      },
    }));

    const { el } = await render(`[commit](${href})`, { post } as Partial<ApiClient>, "workspace-1");

    expect(post).toHaveBeenCalledWith("/github-links/resolve", { urls: [href], workspaceId: "workspace-1" });
    const card = el.querySelector(".github-link-card.is-commit") as HTMLAnchorElement | null;
    expect(card?.textContent).toContain("123e456: Tighten resolver");
  });

  // Failure this catches: a link to another site that only shares the media path was turned into
  // an attachment chip, and clicking it downloaded the remote file as if it were a Kanera upload.
  it("leaves media-shaped links on another origin as ordinary links", async () => {
    const { el } = await render("[Payroll.pdf](https://files.example/api/media/x/payroll.pdf)");
    vi.stubGlobal("fetch", vi.fn());
    const link = el.querySelector("a") as HTMLAnchorElement;
    expect(link.classList.contains("attachment-link-chip")).toBe(false);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("downloads Kanera media links with their rendered attachment file name", async () => {
    const href = `${window.location.origin}/api/media/client-1/cards/card-1/01901234-5678-7abc-8def-0123456789ab.docx?t=token&e=9999999999999`;
    const { el } = await render(`[Project brief.docx](${href})`);

    const blob = new Blob(["doc"], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: true, blob: () => Promise.resolve(blob) })));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:description-download");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    let anchor: HTMLAnchorElement | null = null;
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tagName: string, options?: ElementCreationOptions) => {
      const element = originalCreateElement(tagName, options);
      if (tagName.toLowerCase() === "a") anchor = element as HTMLAnchorElement;
      return element;
    });

    const mediaLink = el.querySelector("a") as HTMLAnchorElement;
    mediaLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith(href));
    await vi.waitFor(() => expect(click).toHaveBeenCalledTimes(1));

    const downloadAnchor = anchor as HTMLAnchorElement | null;
    expect(downloadAnchor?.href).toBe("blob:description-download");
    expect(downloadAnchor?.download).toBe("Project brief.docx");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:description-download");
  });

  it("copies rendered markdown as structured plain text", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { el, fixture } = await render([
      "## Plan",
      "",
      "- Parent",
      "  - Child",
      "- [x] Draft",
      "- [ ] Review",
      "",
      "1. First",
      "2. Second",
      "",
      "| Field | Value |",
      "| --- | --- |",
      "| Owner | Ada |",
      "",
      "> Keep it tidy",
      "",
      "```ts",
      "const ready = true;",
      "```",
    ].join("\n"));
    fixture.componentRef.setInput("showCopy", true);
    fixture.detectChanges();

    const button = el.querySelector(".dv-copy-btn") as HTMLButtonElement;
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await fixture.whenStable();

    expect(writeText).toHaveBeenCalledWith([
      "Plan",
      "",
      "- Parent",
      "    - Child",
      "- [x] Draft",
      "- [ ] Review",
      "",
      "1. First",
      "2. Second",
      "",
      "Field  Value",
      "Owner  Ada",
      "",
      "> Keep it tidy",
      "",
      "const ready = true;",
    ].join("\n"));
    expect(button.getAttribute("aria-label")).toBe("Copied text");
  });

});

describe("DescriptionViewerComponent leading reply quote", () => {
  async function render(value: string, collapse = true) {
    TestBed.configureTestingModule({
      imports: [DescriptionViewerComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { post: vi.fn(async () => ({ links: {} })) } },
      ],
    });
    const fixture = TestBed.createComponent(DescriptionViewerComponent);
    fixture.componentRef.setInput("value", value);
    fixture.componentRef.setInput("collapseLeadingQuote", collapse);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const click = async (target: Element) => {
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      fixture.detectChanges();
      await fixture.whenStable();
    };
    return { el, fixture, click };
  }

  const quote = (text: string) => text.split("\n").map((line) => `> ${line}`).join("\n");
  const longQuote = quote(`**Ada wrote:**\n\n${"Moving password hashes onto the user table. ".repeat(8)}`);
  const reply = "Please test this on dev.";

  afterEach(() => TestBed.resetTestingModule());

  it("collapses a long quote that opens a comment and toggles it open and closed", async () => {
    const { el, click } = await render(`${longQuote}\n\n${reply}`);
    const blockquote = () => el.querySelector("blockquote")!;
    const toggle = () => el.querySelector<HTMLButtonElement>(".dv-quote-toggle")!;

    expect(blockquote().classList).toContain("dv-reply-quote");
    expect(blockquote().classList).toContain("is-collapsed");
    expect(blockquote().nextElementSibling).toBe(toggle());
    expect(toggle().textContent).toBe("Show full quote");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().querySelector("i")?.className).toBe("ti ti-chevron-down");
    expect(toggle().type).toBe("button");
    expect(toggle().querySelector("i")?.getAttribute("aria-hidden")).toBe("true");
    // The reply itself is untouched.
    expect(el.querySelector("blockquote + button + p")?.textContent).toBe(reply);

    await click(toggle());
    expect(blockquote().classList).not.toContain("is-collapsed");
    expect(toggle().textContent).toBe("Hide quote");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().querySelector("i")?.className).toBe("ti ti-chevron-up");

    await click(toggle());
    expect(blockquote().classList).toContain("is-collapsed");
  });

  it("opens a collapsed quote when its preview is clicked, but not from a link inside it", async () => {
    const { el, click } = await render(`${quote("[spec](https://example.com/spec)")}\n${longQuote}\n\n${reply}`);
    const blockquote = el.querySelector("blockquote")!;
    // The comment row behind the viewer must not also react (a saved draft opens its editor on click).
    const host = vi.fn();
    el.addEventListener("click", host);

    await click(blockquote.querySelector("a")!);
    expect(el.querySelector("blockquote")!.classList).toContain("is-collapsed");

    await click(el.querySelector("blockquote p:last-child")!);
    expect(el.querySelector("blockquote")!.classList).not.toContain("is-collapsed");
    expect(host).toHaveBeenCalledTimes(1);

    await click(el.querySelector(".dv-quote-toggle")!);
    expect(el.querySelector("blockquote")!.classList).toContain("is-collapsed");
    expect(host).toHaveBeenCalledTimes(1);
  });

  it("collapses past 280 characters of quoted text or 4 quoted blocks", async () => {
    const atLimit = await render(`> ${"a".repeat(280)}\n\n${reply}`);
    expect(atLimit.el.querySelector(".dv-quote-toggle")).toBeNull();
    TestBed.resetTestingModule();

    const overLimit = await render(`> ${"a".repeat(281)}\n\n${reply}`);
    expect(overLimit.el.querySelector(".dv-quote-toggle")).not.toBeNull();
    TestBed.resetTestingModule();

    const fourBlocks = await render(`${quote("one\n\ntwo\n\n- three\n- four")}\n\n${reply}`);
    expect(fourBlocks.el.querySelector(".dv-quote-toggle")).toBeNull();
    TestBed.resetTestingModule();

    const fiveBlocks = await render(`${quote("one\n\ntwo\n\n- three\n- four\n- five")}\n\n${reply}`);
    expect(fiveBlocks.el.querySelector(".dv-quote-toggle")).not.toBeNull();
  });

  it("leaves a quote alone when it does not open the comment or the host has not opted in", async () => {
    const later = await render(`${reply}\n\n${longQuote}`);
    expect(later.el.querySelector(".dv-quote-toggle")).toBeNull();
    expect(later.el.querySelector("blockquote")?.classList).not.toContain("dv-reply-quote");
    TestBed.resetTestingModule();

    const description = await render(`${longQuote}\n\n${reply}`, false);
    expect(description.el.querySelector(".dv-quote-toggle")).toBeNull();
    expect(description.el.querySelector("blockquote")?.className).toBe("");
  });
});

describe("DescriptionViewerComponent code blocks", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function render(value: string, changedFrom: string | null = null) {
    TestBed.configureTestingModule({
      imports: [DescriptionViewerComponent],
      providers: [provideZonelessChangeDetection(), { provide: ApiClient, useValue: { post: vi.fn(async () => ({ links: {} })) } }],
    });
    const fixture = TestBed.createComponent(DescriptionViewerComponent);
    fixture.componentRef.setInput("value", value);
    fixture.componentRef.setInput("changedFrom", changedFrom);
    fixture.detectChanges();
    // The grammars are a lazy chunk; wait for it, then for the re-render it triggers.
    await loadCodeHighlighter();
    await fixture.whenStable();
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, fixture };
  }

  it("highlights a fenced block in its language and gives it a copy button", async () => {
    const { el } = await render("```ts\nconst answer: number = 42; // done\n```");

    const block = el.querySelector(".k-code-block");
    expect(block?.querySelector("pre > code.language-ts")?.textContent).toBe("const answer: number = 42; // done\n");
    expect(block?.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(block?.querySelector(".hljs-number")?.textContent).toBe("42");
    expect(block?.querySelector(".hljs-comment")?.textContent).toBe("// done");
    const copy = block?.querySelector("button.k-code-copy");
    expect(copy?.getAttribute("type")).toBe("button");
    expect(copy?.getAttribute("aria-label")).toBe("Copy code");
  });

  it("leaves fences without a known language plain but still copyable", async () => {
    const { el } = await render("```\nconst a = 1\n```\n\n```nosuchlang\nlet b = <i>2</i>\n```");

    const codes = Array.from(el.querySelectorAll(".k-code-block code"));
    expect(codes).toHaveLength(2);
    expect(codes.map((code) => code.childElementCount)).toEqual([0, 0]);
    expect(codes[1]?.textContent).toBe("let b = <i>2</i>\n");
    expect(el.querySelectorAll("button.k-code-copy")).toHaveLength(2);
  });

  it("copies only that block's code without reaching the host, then resets its label", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { el } = await render("Intro\n\n```js\nconsole.log(\"hi\");\n```\n\n```py\nprint(1)\n```");
    const hostClick = vi.fn();
    el.addEventListener("click", hostClick);
    vi.useFakeTimers();

    const copy = el.querySelectorAll<HTMLButtonElement>("button.k-code-copy")[1]!;
    copy.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(writeText).toHaveBeenCalledWith("print(1)");
    expect(hostClick).not.toHaveBeenCalled();
    expect(copy.getAttribute("aria-label")).toBe("Copied");
    expect(copy.classList.contains("is-copied")).toBe(true);
    expect(copy.querySelector("i")?.className).toBe("ti ti-copy-check");

    await vi.advanceTimersByTimeAsync(1400);
    expect(copy.getAttribute("aria-label")).toBe("Copy code");
    expect(copy.classList.contains("is-copied")).toBe(false);
  });

  it("does not claim a copy that the clipboard refused", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } });
    const { el } = await render("```ts\nx\n```");

    const copy = el.querySelector<HTMLButtonElement>("button.k-code-copy")!;
    copy.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(copy.getAttribute("aria-label")).toBe("Copy code");
  });

  it("leaves code plain in the change view so its marks survive", async () => {
    const { el } = await render("```ts\nconst a = 2\n```", "```ts\nconst a = 1\n```");

    expect(el.querySelector(".k-code-block")).toBeNull();
    expect(el.querySelector(".hljs-keyword")).toBeNull();
  });
});

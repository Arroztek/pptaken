<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  /questions/<id>: one questions page (ADR-027), kept live by startHost (the presenter window uses the same logic).
  Left: how people join (QR, code, link), what the room screen shows, the switches, the download and "End and
  delete" (asked once, cannot be undone). Right: the questions, to review first, hidden last, each with its actions.
  Audience text is untrusted: text interpolation only, drawn through softBreaks (a very long word breaks with a
  hyphen instead of widening the page). A reorder slides into place (qa-motion), and waits while a pointer is pressed
  on one of the list's buttons.
-->
<script lang="ts">
  import { startHost, type HostActions, type HostState } from "@pptaken/realtime/qa-host";
  import { qaLabels } from "@pptaken/realtime/qa-i18n";
  import { createReorderMotion } from "@pptaken/realtime/qa-motion";
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { BigCode, Button, CopyField, Dialog, EmptyState, FramedQR, Loader, Notice, toast } from "@pptaken/ui";
  import { tick } from "svelte";
  import PageLayout from "../components/PageLayout.svelte";
  import { loadQr, qrPath, shortUrl } from "../lib/questions";
  import { questionsIdOf } from "../lib/router";
  import { prefs, route, t } from "../lib/state.svelte";

  type Question = HostState["questions"][number];

  const id = $derived(questionsIdOf(route.path) ?? "");
  const qa = $derived(qaLabels(prefs.locale));
  let host = $state.raw<HostState | null>(null);
  let hostActions = $state.raw<HostActions | null>(null);
  let busy = $state<string | null>(null);
  let endOpen = $state(false);
  let qr = $state<{ size: number; d: string } | null>(null);
  /** The question list (rows are `.qa-q`, keyed by id). Not reactive on purpose: only the motion reads it. */
  const refs: { list?: HTMLElement } = {};

  $effect(() => {
    const sessionId = id;
    host = null;
    hostActions = null;
    let toastShown = false;
    let sort: HostState["sort"] | null = null;
    const motion = createReorderMotion({
      doc: document,
      list: () => refs.list ?? null,
      row: ".qa-q",
      mark: ".qa-q__votes",
      color: "--ppt-accent",
    });
    const apply = (state: HostState, next: HostActions) => {
      if (state.phase === "ended" && host?.phase === "ready" && !toastShown) {
        toastShown = true;
        toast.show(t("questions.endedToast"), { icon: "trash" });
      }
      // Slides a reorder (not the first list, not a switch of the sort); keeps focus on the control that had it.
      motion.before(sort !== null && state.sort === sort);
      sort = state.sort;
      const active = document.activeElement;
      const keep = active instanceof HTMLElement && refs.list?.contains(active) ? active : null;
      host = state;
      hostActions = next;
      if (keep)
        void tick().then(() => {
          if (keep.isConnected && document.activeElement !== keep) keep.focus({ preventScroll: true });
        });
    };
    const controller = startHost({
      sessionId,
      // A pointer pressed on a button of the list: the change waits for the release, so nothing moves under it.
      render: (state, next) => {
        if (!motion.hold(() => apply(state, next))) apply(state, next);
      },
    });
    return () => {
      controller.stop();
      motion.stop();
    };
  });

  // The QR follows the join link (a new code changes it).
  const joinUrl = $derived(host?.qa?.joinUrl ?? "");
  $effect(() => {
    const url = joinUrl;
    if (!url) return;
    let cancelled = false;
    loadQr()
      .then((encode) => {
        if (!cancelled) qr = qrPath(encode(url));
      })
      .catch(() => {
        if (!cancelled) qr = null;
      });
    return () => {
      cancelled = true;
    };
  });

  async function run(key: string, task: () => Promise<void>) {
    busy = key;
    try {
      await task();
    } finally {
      busy = null;
    }
  }

  async function end() {
    if (!hostActions) return;
    await run("end", () => hostActions!.end());
    endOpen = false;
  }

  const held = $derived(host?.questions.filter((q) => q.status === "held") ?? []);
  const visible = $derived(host?.questions.filter((q) => q.status === "visible") ?? []);
  const hidden = $derived(host?.questions.filter((q) => q.status === "hidden") ?? []);
  const heading = $derived(host?.qa ? host.qa.title || host.qa.deckTitle || t("questions.pageTitle") : t("questions.pageTitle"));

  function votesText(q: Question): string {
    return q.votes === 1 ? qa.oneVote : qa.votes.replace("{count}", String(q.votes));
  }

  function onScreen(q: Question): boolean {
    return host?.qa?.screen.show === "question" && host.qa.screen.questionId === q.id;
  }

  function screenText(): string {
    const show = host?.qa?.screen.show;
    return show === "code" ? t("questions.screenCode") : show === "question" ? t("questions.screenQuestion") : t("questions.screenNone");
  }
</script>

{#snippet item(q: Question)}
  <li class="qa-q ppt-card" data-id={q.id} data-votes={q.votes} data-status={q.status} data-answered={q.answered} data-screen={onScreen(q)}>
    <p class="qa-q__text">{softBreaks(q.text)}</p>
    <p class="qa-q__meta">
      <span class="qa-q__votes">{votesText(q)}</span>
      <span>{q.name === null ? qa.anonymous : softBreaks(q.name)}</span>
      {#if q.answered}<span class="ppt-badge badge-ok"><span class="ppt-badge__dot" aria-hidden="true"></span>{qa.answered}</span>{/if}
      {#if onScreen(q)}<span class="ppt-badge qa-q__screen"><span class="ppt-badge__dot" aria-hidden="true"></span>{qa.onScreen}</span>{/if}
    </p>
    {#if hostActions}
      {@const a = hostActions}
      <div class="qa-q__actions">
        {#if q.status === "held"}
          <Button size="sm" variant="primary" icon="check" loading={busy === `approve:${q.id}`}
            onclick={() => run(`approve:${q.id}`, () => a.setStatus(q.id, "visible"))}>{qa.approve}</Button>
          <Button size="sm" variant="ghost" loading={busy === `hide:${q.id}`}
            onclick={() => run(`hide:${q.id}`, () => a.setStatus(q.id, "hidden"))}>{qa.hide}</Button>
        {:else if q.status === "visible"}
          {#if onScreen(q)}
            <Button size="sm" variant="primary" icon="desktop" loading={busy === `screen:${q.id}`}
              onclick={() => run(`screen:${q.id}`, () => a.setScreen("none"))}>{qa.hideScreen}</Button>
          {:else}
            <Button size="sm" variant="secondary" icon="desktop" loading={busy === `screen:${q.id}`}
              onclick={() => run(`screen:${q.id}`, () => a.setScreen("question", q.id))}>{qa.showQuestion}</Button>
          {/if}
          <Button size="sm" variant="secondary" icon={q.answered ? undefined : "check"} loading={busy === `answered:${q.id}`}
            onclick={() => run(`answered:${q.id}`, () => a.setAnswered(q.id, !q.answered))}
            >{q.answered ? qa.markUnanswered : qa.markAnswered}</Button>
          <Button size="sm" variant="ghost" loading={busy === `hide:${q.id}`}
            onclick={() => run(`hide:${q.id}`, () => a.setStatus(q.id, "hidden"))}>{qa.hide}</Button>
        {:else}
          <Button size="sm" variant="ghost" icon="arrow-u-up-left" loading={busy === `restore:${q.id}`}
            onclick={() => run(`restore:${q.id}`, () => a.setStatus(q.id, "visible"))}>{qa.restore}</Button>
        {/if}
      </div>
    {/if}
  </li>
{/snippet}

{#snippet group(key: string, label: string, list: Question[])}
  {#if list.length > 0}
    <section class="qa-group" aria-labelledby="qa-{key}">
      <h3 class="qa-group__title" id="qa-{key}">{label} <span class="qa-group__count">{list.length}</span></h3>
      <ul class="qa-list">
        {#each list as q (q.id)}{@render item(q)}{/each}
      </ul>
    </section>
  {/if}
{/snippet}

{#if !host || host.phase === "loading"}
  <PageLayout back={{ href: "/questions", label: t("questions.back") }} title={t("questions.pageTitle")}>
    <Loader />
  </PageLayout>
{:else if host.phase !== "ready" || !host.qa}
  <PageLayout back={{ href: "/questions", label: t("questions.back") }} title={t("questions.pageTitle")}>
    {#if host.failed && host.phase === "closed"}
      <Notice tone="danger" title={t("questions.loadError")}>
        <div><Button size="sm" onclick={() => location.reload()}>{t("app.retry")}</Button></div>
      </Notice>
    {:else}
      <EmptyState
        title={host.phase === "ended" ? qa.endedText : t("questions.notOpenTitle")}
        text={t("questions.notOpenText")}
        headingLevel={2}
      >
        {#snippet actions()}
          <Button variant="secondary" href="/questions">{t("questions.back")}</Button>
        {/snippet}
      </EmptyState>
    {/if}
  </PageLayout>
{:else}
  {@const session = host.qa}
  {@const a = hostActions}
  <PageLayout
    back={{ href: "/questions", label: t("questions.back") }}
    title={softBreaks(heading)}
    subtitle={session.deckTitle && session.title !== session.deckTitle ? softBreaks(t("questions.forDeck", { title: session.deckTitle })) : undefined}
  >
    {#if host.failed}
      <Notice tone="danger" title={qa.failed} />
    {/if}
    <div class="qa-page">
      <div class="qa-side">
        <section class="ppt-card qa-card" aria-labelledby="qa-join-title" data-testid="qa-join">
          <h2 class="ppt-h3" id="qa-join-title">{t("questions.joinTitle")}</h2>
          <p class="qa-card__text">{t("questions.joinText")}</p>
          <div class="qa-join">
            {#if qr}
              <FramedQR caption={qa.scan} size={176}>
                <svg viewBox="0 0 {qr.size} {qr.size}" role="img" aria-label={qa.scan} shape-rendering="crispEdges"
                  ><path d={qr.d} fill="#000" /></svg
                >
              </FramedQR>
            {/if}
            <BigCode code={session.code} label={t("questions.codeLabel")} />
          </div>
          <CopyField value={session.joinUrl} label={t("questions.linkLabel")} copyLabel={qa.copyLink} />
          {#if a}
            <div><Button size="sm" variant="ghost" loading={busy === "code"} onclick={() => run("code", () => a.newCode())}>{qa.newCode}</Button></div>
          {/if}
        </section>

        <section class="ppt-card qa-card" aria-labelledby="qa-screen-title" data-testid="qa-screen">
          <h2 class="ppt-h3" id="qa-screen-title">{t("questions.screenTitle")}</h2>
          <p class="qa-card__text">{t("questions.screenText")}</p>
          <p class="qa-screen-state" data-show={session.screen.show} role="status">
            <span class="ppt-dot" class:ppt-dot--success={session.screen.show !== "none"} aria-hidden="true"></span>
            {screenText()}
          </p>
          {#if a}
            <div class="qa-card__actions">
              {#if session.screen.show === "none"}
                <Button variant="primary" icon="desktop" loading={busy === "screen"} onclick={() => run("screen", () => a.setScreen("code"))}>{qa.showCode}</Button>
              {:else}
                <Button variant="primary" loading={busy === "screen"} onclick={() => run("screen", () => a.setScreen("none"))}>{qa.hideScreen}</Button>
              {/if}
              <Button variant="secondary" icon="arrow-right" href="/questions/{encodeURIComponent(session.id)}/screen" target="_blank"
                >{t("questions.openScreen")}<span class="ppt-sr-only"> {t("deck.newTab")}</span></Button
              >
            </div>
          {/if}
        </section>

        <section class="ppt-card qa-card" aria-labelledby="qa-settings-title" data-testid="qa-settings">
          <h2 class="ppt-h3" id="qa-settings-title">{qa.settings}</h2>
          {#if a}
            <label class="check">
              <input type="checkbox" role="switch" name="qa-accepting" checked={session.accepting} disabled={busy === "accepting"}
                onchange={(e) => run("accepting", () => a.update({ accepting: e.currentTarget.checked }))} />
              <span>{qa.accepting}</span>
            </label>
            <label class="check">
              <input type="checkbox" role="switch" name="qa-review" checked={session.review} disabled={busy === "review"}
                onchange={(e) => run("review", () => a.update({ review: e.currentTarget.checked }))} />
              <span>{qa.review}</span>
            </label>
            <div class="qa-card__actions qa-card__actions--split">
              <a class="ppt-btn ppt-btn--secondary ppt-btn--sm" href={a.exportUrl()} download>{qa.download}</a>
              <Button size="sm" variant="danger" icon="trash" onclick={() => (endOpen = true)}>{qa.end}</Button>
            </div>
          {/if}
          <p class="qa-card__text ppt-small">{qa.expires} · {host.connection === "live" ? t("questions.live") : t("questions.polling")}</p>
        </section>
      </div>

      <section class="qa-main" aria-labelledby="qa-list-title" data-testid="qa-list" bind:this={refs.list}>
        <div class="qa-main__head">
          <h2 class="ppt-h2" id="qa-list-title">{qa.questions}</h2>
          {#if a && host.questions.length > 1}
            <div class="seg" role="group" aria-label={qa.questions}>
              <button type="button" class="seg__btn" aria-pressed={host.sort === "top"} onclick={() => a.setSort("top")}>{qa.sortTop}</button>
              <button type="button" class="seg__btn" aria-pressed={host.sort === "new"} onclick={() => a.setSort("new")}>{qa.sortNew}</button>
            </div>
          {/if}
        </div>
        {#if !session.accepting}
          <Notice title={qa.paused} />
        {/if}
        {#if host.questions.length === 0}
          <p class="qa-none">{qa.noQuestions}</p>
        {:else}
          {@render group("held", qa.toReview, held)}
          {@render group("visible", qa.questions, visible)}
          {@render group("hidden", qa.hidden, hidden)}
        {/if}
      </section>
    </div>
  </PageLayout>

  <Dialog bind:open={endOpen} title={qa.end} dismissible={false}>
    <p>{qa.endConfirm}</p>
    {#snippet actions()}
      <Button variant="secondary" onclick={() => (endOpen = false)}>{qa.cancel}</Button>
      <Button variant="danger" icon="trash" loading={busy === "end"} onclick={end}>{qa.end}</Button>
    {/snippet}
  </Dialog>
{/if}

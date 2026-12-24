<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  /quiz/<id>: one live quiz (ADR-028), kept live by startQuizHost. On top, the control with its one main button. In
  the lobby, the question editor under it. At the side, how people join, who is in (each can be removed) and the end
  of the quiz (asked once, cannot be undone).
-->
<script lang="ts">
  import { type QuizHostActions, type QuizHostState, startQuizHost } from "@pptaken/realtime/quiz-host";
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { BigCode, Button, CopyField, Dialog, EmptyState, FramedQR, IconButton, Loader, Notice, toast } from "@pptaken/ui";
  import PageLayout from "../components/PageLayout.svelte";
  import QuizControl from "../components/QuizControl.svelte";
  import QuizEditor from "../components/QuizEditor.svelte";
  import { loadQr, qrPath } from "../lib/questions";
  import { quizIdOf } from "../lib/router";
  import { route, t } from "../lib/state.svelte";
  import "../quiz.css";

  const id = $derived(quizIdOf(route.path) ?? "");
  let host = $state.raw<QuizHostState | null>(null);
  let actions = $state.raw<QuizHostActions | null>(null);
  let editor = $state<QuizEditor | null>(null);
  let ready = $state(0);
  let endOpen = $state(false);
  let ending = $state(false);
  let wasLive = $state(false);
  let qr = $state<{ size: number; d: string } | null>(null);

  $effect(() => {
    host = null;
    wasLive = false;
    const controller = startQuizHost({
      quizId: id,
      role: "host",
      render: (state, next) => {
        if (state.phase === "ended" && host?.phase === "ready") toast.show(t("quizzes.endedToast"), { icon: "trash" });
        if (state.connection === "live") wasLive = true;
        host = state;
        actions = next;
      },
    });
    return () => controller.stop();
  });

  const joinUrl = $derived(host?.quiz?.joinUrl ?? "");
  $effect(() => {
    const url = joinUrl;
    if (!url) return;
    let cancelled = false;
    loadQr()
      .then((encode) => {
        if (!cancelled) qr = qrPath(encode(url));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  });

  const inLobby = $derived(host?.room?.phase === "lobby");
  const roster = $derived(host?.room?.roster ?? []);

  async function rename(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget;
    await actions?.save({ title: input.value.trim() });
  }

  async function remove(player: { id: string; name: string }) {
    await actions?.remove(player.id);
    if (host && !host.failed) toast.show(t("quizzes.removedToast", { name: player.name }), { icon: "x" });
  }

  async function end() {
    ending = true;
    await actions?.end();
    ending = false;
    endOpen = false;
  }
</script>

{#if !host || host.phase === "loading"}
  <PageLayout back={{ href: "/quiz", label: t("quizzes.back") }} title={t("quizzes.pageTitle")}>
    <Loader />
  </PageLayout>
{:else if host.phase === "ended" || host.phase === "error" || !host.quiz || !host.room || !actions}
  <PageLayout back={{ href: "/quiz", label: t("quizzes.back") }} title={t("quizzes.pageTitle")}>
    {#if host.phase === "ended"}
      <EmptyState title={t("quizzes.notOpenTitle")} text={t("quizzes.notOpenText")} headingLevel={2}>
        {#snippet actions()}
          <Button variant="primary" href="/quiz">{t("quizzes.createTitle")}</Button>
        {/snippet}
      </EmptyState>
    {:else}
      <Notice tone="danger" title={t("quizzes.loadError")}>
        <div><Button size="sm" onclick={() => location.reload()}>{t("app.retry")}</Button></div>
      </Notice>
    {/if}
  </PageLayout>
{:else}
  {@const quiz = host.quiz}
  {@const act = actions}
  <PageLayout back={{ href: "/quiz", label: t("quizzes.back") }} title={softBreaks(host.room.title || t("quizzes.pageTitle"))}>
    {#if host.failed}
      <Notice tone="danger" title={t("quizzes.failed")} />
    {:else if wasLive && host.connection === "polling"}
      <Notice tone="warning" title={t("quizzes.reconnecting")} />
    {/if}
    <div class="qz-page">
      <div class="qz-main">
        <QuizControl {host} actions={act} {ready} beforeStart={async () => (await editor?.flush()) ?? true}
          screenHref="/quiz/{encodeURIComponent(quiz.id)}/screen" />
        {#if inLobby}
          <div class="ppt-field qz-title-field">
            <label class="ppt-field__label" for="quiz-title">{t("quizzes.titleLabel")}</label>
            <input class="ppt-input" id="quiz-title" maxlength="80" autocomplete="off" value={quiz.title} placeholder={t("quizzes.titlePlaceholder")} onchange={rename} />
          </div>
          <div class="check-field">
            <label class="check">
              <input type="checkbox" checked={quiz.showOnPhones} onchange={(e) => act.save({ showOnPhones: e.currentTarget.checked })}
                aria-describedby="quiz-phones-hint" />
              <span>{t("quizzes.phonesLabel")}</span>
            </label>
            <p class="check-field__hint" id="quiz-phones-hint">{t(quiz.showOnPhones ? "quizzes.phonesOn" : "quizzes.phonesOff")}</p>
          </div>
          <QuizEditor bind:this={editor} bind:ready initial={quiz.questions} save={(questions) => act.save({ questions })} />
        {/if}
      </div>

      <div class="qa-side">
        <section class="ppt-card qa-card" aria-labelledby="quiz-join-title" data-testid="quiz-join">
          <h2 class="ppt-h3" id="quiz-join-title">{t("quizzes.joinTitle")}</h2>
          <div class="qa-join">
            {#if qr}
              <FramedQR size={128}>
                <svg viewBox="0 0 {qr.size} {qr.size}" role="img" aria-label={t("quizScreen.qrLabel")} shape-rendering="crispEdges"
                  ><path d={qr.d} fill="#000" /></svg>
              </FramedQR>
            {/if}
            <BigCode code={quiz.code} label={t("quizzes.codeLabel")} />
          </div>
          <CopyField value={quiz.joinUrl} label={t("quizzes.linkLabel")} copyLabel={t("quizzes.copyLink")} />
        </section>

        <section class="ppt-card qa-card" aria-labelledby="quiz-people-title" data-testid="quiz-people">
          <h2 class="ppt-h3" id="quiz-people-title">{t("quizzes.peopleTitle")} <span class="qa-group__count">{host.room.playerCount}</span></h2>
          {#if roster.length === 0}
            <p class="qa-card__text">{t("quizzes.peopleNone")}</p>
          {:else}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
            <ul class="qz-people" tabindex="0" aria-labelledby="quiz-people-title">
              {#each roster as player (player.id)}
                <li><span>{softBreaks(player.name)}</span><IconButton icon="x" size="sm" label={t("quizzes.remove", { name: player.name })} onclick={() => remove(player)} /></li>
              {/each}
            </ul>
          {/if}
        </section>

        <section class="ppt-card qa-card" aria-labelledby="quiz-end-title">
          <h2 class="ppt-h3" id="quiz-end-title">{t("quizzes.end")}</h2>
          <p class="qa-card__text">{t("quizzes.temporary")}</p>
          <div><Button size="sm" variant="danger" icon="trash" onclick={() => (endOpen = true)}>{t("quizzes.end")}</Button></div>
        </section>
      </div>
    </div>
  </PageLayout>

  <Dialog bind:open={endOpen} title={t("quizzes.endTitle")} dismissible={false}>
    <p>{t("quizzes.endText")}</p>
    {#snippet actions()}
      <Button variant="secondary" onclick={() => (endOpen = false)}>{t("quizzes.cancel")}</Button>
      <Button variant="danger" icon="trash" loading={ending} onclick={end}>{t("quizzes.end")}</Button>
    {/snippet}
  </Dialog>
{/if}

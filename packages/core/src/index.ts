// SPDX-License-Identifier: AGPL-3.0-or-later
// @pptaken/core: the domain and use cases of PPTaken, and the ports (interfaces) adapters implement.
// Zero I/O: this package never touches the network, the file system or a database (see README "Dependency rules").

import type { Clock, IdGenerator } from "./ports.js";
import { createUlidFactory, type RandomSource } from "./ulid.js";

export {
  type CoreConfig,
  type CoreConfigInput,
  type CoreLimits,
  DAY_MS,
  DEFAULT_CONFIG,
  DEFAULT_LIMITS,
  DEFAULT_VENDOR_LIMITS,
  resolveConfig,
  type VendorLimits,
} from "./config.js";
export { type Core, type CoreDeps, createCore } from "./core.js";
export {
  applySlideEdits,
  assetRefsOf,
  type CoreWarning,
  type CoreWarningCode,
  countSteps,
  type OutlineItem,
  outlineOf,
  type SlideUpsert,
  sanitizeAndCheck,
  scriptWarnings,
  validateDeck,
} from "./deck.js";
export {
  DomainError,
  type DomainErrorBody,
  type DomainErrorInit,
  ERROR_CODES,
  type ErrorCode,
  isDomainError,
  limitExceeded,
  validationError,
} from "./errors.js";
export {
  base64Url,
  createLiveSessions,
  DEVICE_CREDENTIAL_PATTERN,
  type DeviceRecord,
  type DeviceStatus,
  LIVE_SESSION_TTL_MS,
  type LiveDeps,
  type LiveSessionRecord,
  type LiveSessionStore,
  type LiveSessions,
  MAX_REMOTES,
  PAIRING_SECRET_PATTERN,
  PAIRING_TTL_MS,
  type PairingRecord,
  type PairResult,
  type ResolvedDevice,
} from "./live.js";
export {
  decodeUtf8Strict,
  FONT_MEDIA_TYPES,
  type FontMediaType,
  normalizeMediaType,
  RASTER_MEDIA_TYPES,
  type RasterMediaType,
  type SniffResult,
  sniffFont,
  sniffImage,
} from "./media.js";
export type {
  ActorRef,
  ApprovalMode,
  AssetRecord,
  AssetRepository,
  AuditEntry,
  AuditLog,
  AuditResult,
  BlobInfo,
  BlobPutOptions,
  BlobPutResult,
  BlobStore,
  Clock,
  ConverterLimits,
  DeckHeadUpdate,
  DeckListQuery,
  DeckRecord,
  DeckRepository,
  IdempotencyRecord,
  IdempotencyRepository,
  IdGenerator,
  PptxConversionOutput,
  PptxConverter,
  Repositories,
  RevisionRecord,
  RevisionRepository,
  RevisionSummary,
  ScriptApprovalRecord,
  ScriptApprovalRepository,
  ScriptErrorKind,
  ScriptErrorRecord,
  ScriptErrorRepository,
  ShareLinkKind,
  ShareLinkPatch,
  ShareLinkRecord,
  ShareLinkRepository,
  ShareLinkRevokeReason,
  ShareLinkSecrets,
  UnitOfWork,
  VendorErrorCode,
  VendorFetcher,
  VendorFetchRequest,
  VendorFetchResult,
  VendorKind,
} from "./ports.js";
export {
  type Actor,
  type CallContext,
  DEFAULT_WORKSPACE_ID,
  ownerPrincipal,
  type Principal,
  requireOwner,
  requireOwnerOrSystem,
  requireScope,
  SCOPES,
  type Scope,
  systemPrincipal,
} from "./principal.js";
export {
  cleanErrorText,
  SCRIPT_ERROR_HINT_TEXT,
  SCRIPT_ERROR_KINDS,
  SCRIPT_ERROR_LIMITS,
  type ScriptErrorHint,
  scriptErrorFingerprint,
  scriptErrorHint,
} from "./script-errors.js";
export {
  type LineageDecision,
  libKey,
  lineageDecision,
  SCRIPTS_DIGEST_PATTERN,
  SCRIPTS_DIGEST_VERSION,
  type ScriptsState,
  type ScriptsSummary,
  scriptsDigest,
  scriptsStateOf,
  scriptsSummary,
  untrustedLibs,
} from "./scripts.js";
export { sha256Hex, utf8Encode } from "./sha256.js";
export { createUlidFactory, isUlid, type RandomSource, ULID_PATTERN, ulidTime } from "./ulid.js";
export type {
  AddAssetInput,
  AddAssetResult,
  AssetInfo,
} from "./usecases/assets.js";
export type { RevisionWriteResult } from "./usecases/commit.js";
export type { TrustPolicy } from "./usecases/context.js";
export type { ImportHtmlInput, ImportHtmlResult } from "./usecases/import-html.js";
export type {
  ExportedAsset,
  ExportPresentationInput,
  ExportPresentationResult,
  ImportAssetInput,
  ImportPresentationInput,
  ImportPresentationResult,
  PortabilityWarning,
  PptxWarningCode,
} from "./usecases/portability.js";
export type { ImportPptxInput, ImportPptxResult } from "./usecases/pptx.js";
export {
  type CreatePresentationInput,
  type CreatePresentationResult,
  type GetPresentationInput,
  INCLUDE_PARTS,
  type IncludePart,
  type ListPresentationsInput,
  type Page,
  type PresentationSummary,
  type PresentationView,
  type PurgeResult,
  type SlideInput,
  type SlideView,
  type ThemeInput,
  type TrashResult,
  type UpdatePresentationInput,
  type UpdateSlidesInput,
} from "./usecases/presentations.js";
export type { RevisionDetail, RevisionInfo } from "./usecases/revisions.js";
export type {
  ReportScriptErrorsResult,
  ScriptErrorsResult,
  ScriptErrorsStatus,
  ScriptErrorView,
} from "./usecases/script-errors.js";
export type { ScriptSource, ScriptsReview, ScriptsStatus } from "./usecases/scripts.js";
export {
  type CreateShareLinkInput,
  cleanShareLabel,
  type ResolvedShareLink,
  SHARE_LINK_KINDS,
  SHARE_LINK_LIMITS,
  type ShareLinkView,
  type UpdateShareLinkInput,
} from "./usecases/share-links.js";
export {
  provenanceUrl,
  type VendoredAsset,
  type VendorReportEntry,
  type VendorWarningCode,
} from "./usecases/vendoring.js";
export {
  type CheckedResource,
  checkVendored,
  isServableAssetType,
  isVendorError,
  libLabelOf,
  looksLikeModule,
  VENDOR_MAX_BYTES,
  VendorError,
} from "./vendor.js";

/** The system clock (`Date.now()`). */
export const systemClock: Clock = { now: () => Date.now() };

/**
 * The production {@link IdGenerator}: monotonic ULIDs over the given clock and random source. The random source
 * is injected to keep the core free of platform APIs; in Node pass
 * `(n) => crypto.getRandomValues(new Uint8Array(n))`.
 */
export function createUlidGenerator(random: RandomSource, clock: Clock = systemClock): IdGenerator {
  const next = createUlidFactory(() => clock.now(), random);
  return { ulid: next };
}
export {
  type AudienceQuestion,
  audienceView,
  cleanName,
  cleanQuestionText,
  cleanTitle,
  createQuestions,
  expiresAtOf,
  type HostQuestion,
  hostView,
  looksLikeLink,
  newCode,
  QA_CODE_ALPHABET,
  QA_CODE_PATTERN,
  QA_HARD_TTL_MS,
  QA_IDLE_MS,
  QA_MAX_QUESTIONS,
  QA_MAX_SESSIONS,
  QA_NAME_MAX,
  QA_QUESTION_MAX,
  QA_QUESTION_MIN,
  QA_TITLE_MAX,
  type QaDeps,
  type QaSessionPatch,
  type QaSessionRecord,
  type QaStore,
  type QuestionRecord,
  type QuestionStatus,
  type Questions,
  type ScreenShow,
  sortQuestions,
  textKeyOf,
  type VoteResult,
} from "./qa.js";
export {
  cleanQuizQuestions,
  closedCount,
  createQuizzes,
  nicknameKey,
  playerViews,
  pointsFor,
  QUIZ_GRACE_MS,
  QUIZ_HARD_TTL_MS,
  QUIZ_IDLE_MS,
  QUIZ_LEAD_MS,
  QUIZ_MAX_PLAYERS,
  QUIZ_MAX_QUESTIONS,
  QUIZ_MAX_SESSIONS,
  QUIZ_NICKNAME_MAX,
  QUIZ_OPTION_MAX,
  QUIZ_OPTIONS_MAX,
  QUIZ_OPTIONS_MIN,
  QUIZ_SECONDS,
  QUIZ_TEXT_MAX,
  type QuizAnswerRecord,
  type QuizData,
  type QuizDeps,
  type QuizPhase,
  type QuizPlayerRecord,
  type QuizPlayerView,
  type QuizQuestion,
  type QuizRoomView,
  type QuizSessionPatch,
  type QuizSessionRecord,
  type QuizStanding,
  type QuizStore,
  type Quizzes,
  quizExpiresAt,
  roomView,
  standings,
} from "./quiz.js";

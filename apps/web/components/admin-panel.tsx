"use client";

import { publicOrdinanceUrl, type BenefitChange } from "@honor/core";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  REVIEW_SOURCES,
  approveReviewChunk,
  clearActiveReviewOperation,
  clearPilotAdminAccess,
  createReviewOperationId,
  getActiveReviewOperation,
  getReviewBatchPage,
  getReviewChange,
  getReviewSummary,
  isApiError,
  reviewChange,
  saveActiveReviewOperation,
  setPilotAdminAccess,
  type ActiveReviewOperation,
  type ReviewBatchPage,
  type ReviewListBenefit,
  type ReviewSource,
  type ReviewSummaryGroup
} from "../lib/api";
import { formatDate } from "../lib/format";
import { AdminOrdinanceSummaryPanel } from "./admin-ordinance-summary-panel";
import { AdminPublishPanel } from "./admin-publish-panel";
import { AdminIngestionPanel } from "./admin-ingestion-panel";
import { AdminReviewDetail } from "./admin-review-detail";

const REVIEW_PAGE_SIZE = 25;

const SOURCE_META: Record<ReviewSource, { label: string; description: string; symbol: string }> = {
  MMA_FACILITIES: {
    label: "병무청 예우시설",
    description: "병무청 예우시설 검색에서 수집한 시설 기본정보",
    symbol: "施"
  },
  MMA_NOTICES: {
    label: "병무청 전국 혜택 공지",
    description: "병무청 공지에서 확인한 전국 단위 혜택",
    symbol: "全"
  },
  LAW_ORDINANCES: {
    label: "법제처 지자체 조례",
    description: "국가법령정보센터 OPEN API에서 확인한 자치법규",
    symbol: "法"
  }
};

function currentBenefit(change: ReviewSummaryGroup["samples"][number]) {
  return change.after ?? change.before;
}

function reviewSourceUrl(benefit: ReviewListBenefit) {
  if (benefit.type === "ORDINANCE") return publicOrdinanceUrl(benefit.source.url, benefit.source.id, benefit.title);
  return benefit.source.url;
}

function progressPercent(operation: ActiveReviewOperation) {
  if (!operation.expectedCount) return 0;
  return Math.min(100, Math.round((operation.approvedCount / operation.expectedCount) * 100));
}

export function AdminPanel() {
  const [groups, setGroups] = useState<ReviewSummaryGroup[]>([]);
  const [unclassifiedCount, setUnclassifiedCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [accessRequired, setAccessRequired] = useState(false);
  const [accessInput, setAccessInput] = useState("");
  const [reviewListGroup, setReviewListGroup] = useState<ReviewSummaryGroup | null>(null);
  const [reviewPage, setReviewPage] = useState<ReviewBatchPage | null>(null);
  const [reviewPageIndex, setReviewPageIndex] = useState(0);
  const [reviewPageCursors, setReviewPageCursors] = useState<Array<string | undefined>>([undefined]);
  const [reviewListLoading, setReviewListLoading] = useState(false);
  const [reviewListError, setReviewListError] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmSelected, setConfirmSelected] = useState(false);
  const [approvingSelected, setApprovingSelected] = useState(false);
  const [selectedResult, setSelectedResult] = useState("");
  const [publishRefresh, setPublishRefresh] = useState(0);
  const [dialogGroup, setDialogGroup] = useState<ReviewSummaryGroup | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [activeOperation, setActiveOperation] = useState<ActiveReviewOperation | null>(null);
  const [busyOperationId, setBusyOperationId] = useState("");
  const [detailChange, setDetailChange] = useState<BenefitChange | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState("");

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await getReviewSummary();
      setGroups(response.groups);
      setUnclassifiedCount(response.unclassifiedCount);
      setAccessRequired(false);
      setAccessInput("");
      return response;
    } catch (caught) {
      if (isApiError(caught, 401) || isApiError(caught, 403)) {
        clearPilotAdminAccess();
        setAccessRequired(true);
        setError(caught.message);
        return;
      }
      setError(caught instanceof Error ? caught.message : "검수 집계를 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setActiveOperation(getActiveReviewOperation());
      void loadSummary();
    });
    return () => {
      active = false;
    };
  }, [loadSummary]);

  useEffect(() => {
    if (!dialogGroup && !reviewListGroup && !detailChange) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busyOperationId || approvingSelected) return;
      if (detailChange) {
        setDetailChange(null);
        return;
      }
      if (confirmSelected) {
        setConfirmSelected(false);
        return;
      }
      setDialogGroup(null);
      setReviewListGroup(null);
      setReviewPage(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [approvingSelected, busyOperationId, confirmSelected, detailChange, dialogGroup, reviewListGroup]);

  const totalPending = useMemo(
    () => unclassifiedCount + groups.reduce((total, group) => total + group.count, 0),
    [groups, unclassifiedCount]
  );

  async function unlockAdmin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessInput.trim()) return;
    setPilotAdminAccess(accessInput);
    await loadSummary();
  }

  async function loadReviewListPage(
    group: ReviewSummaryGroup,
    cursor: string | undefined,
    pageIndex: number,
    cursors: Array<string | undefined>,
  ) {
    setReviewListLoading(true);
    setReviewListError("");
    try {
      const page = await getReviewBatchPage(group, cursor, REVIEW_PAGE_SIZE);
      setSelectedIds([]);
      setConfirmSelected(false);
      setReviewPage(page);
      setReviewPageIndex(pageIndex);
      setReviewPageCursors(cursors);
    } catch (caught) {
      if (isApiError(caught, 401) || isApiError(caught, 403)) {
        clearPilotAdminAccess();
        setAccessRequired(true);
        setReviewListGroup(null);
      }
      setReviewListError(caught instanceof Error ? caught.message : "전체 검수 목록을 불러오지 못했습니다.");
    } finally {
      setReviewListLoading(false);
    }
  }

  function openReviewList(group: ReviewSummaryGroup) {
    const cursors = [undefined];
    setReviewListGroup(group);
    setReviewPage(null);
    setSelectedIds([]);
    setConfirmSelected(false);
    setSelectedResult("");
    setReviewPageIndex(0);
    setReviewPageCursors(cursors);
    void loadReviewListPage(group, undefined, 0, cursors);
  }

  function closeReviewList() {
    setReviewListGroup(null);
    setReviewPage(null);
  }

  async function openReviewDetail(changeId: string) {
    setDetailLoadingId(changeId);
    setReviewListError("");
    try {
      setDetailChange(await getReviewChange(changeId));
    } catch (caught) {
      setReviewListError(caught instanceof Error ? caught.message : "검수 상세를 불러오지 못했습니다.");
    } finally {
      setDetailLoadingId("");
    }
  }

  const selectedChanges = reviewPage?.items.filter((change) => selectedIds.includes(change.id)) ?? [];
  const selectedDeleteCount = selectedChanges.filter((change) => change.action === "DELETE").length;
  const selectionLocked = reviewListLoading || approvingSelected || Boolean(activeOperation) || Boolean(busyOperationId);

  async function approveSelectedChanges() {
    if (!reviewListGroup || !confirmSelected || selectionLocked || !selectedChanges.length) return;
    setApprovingSelected(true);
    setSelectedResult("");
    setReviewListError("");
    const approvedIds = new Set<string>();
    let approvalError = "";
    try {
      for (const change of selectedChanges) {
        try {
          const result = await reviewChange(change.id, "approve");
          if (result?.status === "APPROVED") approvedIds.add(change.id);
        } catch (caught) {
          if (isApiError(caught, 409)) continue;
          approvalError = caught instanceof Error ? caught.message : "선택 항목을 승인하지 못했습니다.";
          break;
        }
      }

      const remaining = selectedChanges.length - approvedIds.size;
      const result = `${approvedIds.size}건 승인 완료${remaining ? ` · ${remaining}건 승인 여부 미확인` : ""}`;
      setSelectedResult(result);
      setNotice(result);
      setConfirmSelected(false);
      setSelectedIds([]);
      setReviewPage((current) => current && {
        ...current,
        items: current.items.filter((change) => !approvedIds.has(change.id)),
        total: current.total - approvedIds.size
      });
      setPublishRefresh((current) => current + 1);
      const summary = await loadSummary();
      const group = summary?.groups.find((item) =>
        item.source === reviewListGroup.source && item.detectedAt === reviewListGroup.detectedAt
      );
      if (group) {
        setReviewListGroup(group);
        await loadReviewListPage(group, undefined, 0, [undefined]);
      } else if (summary) {
        closeReviewList();
      }
      if (approvalError) setReviewListError(approvalError);
    } finally {
      setApprovingSelected(false);
    }
  }

  function previousReviewPage() {
    if (!reviewListGroup || reviewPageIndex <= 0) return;
    const previousIndex = reviewPageIndex - 1;
    void loadReviewListPage(
      reviewListGroup,
      reviewPageCursors[previousIndex],
      previousIndex,
      reviewPageCursors,
    );
  }

  function nextReviewPage() {
    if (!reviewListGroup || !reviewPage?.nextCursor) return;
    const nextIndex = reviewPageIndex + 1;
    const cursors = [...reviewPageCursors.slice(0, nextIndex), reviewPage.nextCursor];
    void loadReviewListPage(reviewListGroup, reviewPage.nextCursor, nextIndex, cursors);
  }

  function openConfirmation(group: ReviewSummaryGroup) {
    setDialogGroup(group);
    setAcknowledged(false);
    setConfirmation("");
    setError("");
    setNotice("");
  }

  async function runOperation(operation: ActiveReviewOperation) {
    setBusyOperationId(operation.operationId);
    setError("");
    setNotice("");
    let current = operation;

    try {
      while (true) {
        const result = await approveReviewChunk({
          source: current.source,
          batchId: current.batchId,
          detectedAt: current.detectedAt,
          expectedCount: current.expectedCount,
          fingerprint: current.fingerprint,
          confirmation: current.confirmation,
          operationId: current.operationId
        });
        current = {
          ...current,
          approvedCount: result.approvedCount,
          remainingCount: result.remainingCount
        };
        saveActiveReviewOperation(current);
        setActiveOperation(current);

        if (result.complete) {
          clearActiveReviewOperation();
          setActiveOperation(null);
          setNotice(`${current.label} ${result.approvedCount.toLocaleString("ko-KR")}건 승인을 완료했습니다.`);
          await loadSummary();
          return;
        }
        if (result.processedCount <= 0) {
          throw new Error("승인 작업이 진행되지 않았습니다. 잠시 후 같은 작업으로 다시 시도해 주세요.");
        }
      }
    } catch (caught) {
      if (isApiError(caught, 401) || isApiError(caught, 403)) {
        clearPilotAdminAccess();
        setAccessRequired(true);
        setError(caught.message);
        return;
      }
      if (caught instanceof ApiError && caught.status === 409) {
        clearActiveReviewOperation();
        setActiveOperation(null);
        await loadSummary();
        setError(`검수 집계가 달라져 작업을 중단하고 최신 상태로 갱신했습니다. ${caught.message}`);
        return;
      }
      setError(
        `${caught instanceof Error ? caught.message : "일괄 승인 요청을 완료하지 못했습니다."} ` +
        "진행 기록은 이 기기에 보관했습니다. 아래 ‘같은 작업으로 계속’ 버튼으로 안전하게 재개할 수 있습니다."
      );
    } finally {
      setBusyOperationId("");
    }
  }

  async function beginBulkReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialogGroup || !acknowledged || confirmation !== dialogGroup.confirmationPhrase) return;

    const operation: ActiveReviewOperation = {
      source: dialogGroup.source,
      batchId: dialogGroup.batchId,
      detectedAt: dialogGroup.detectedAt,
      expectedCount: dialogGroup.count,
      fingerprint: dialogGroup.fingerprint,
      confirmation,
      operationId: createReviewOperationId(),
      label: dialogGroup.label,
      confirmationPhrase: dialogGroup.confirmationPhrase,
      approvedCount: 0,
      remainingCount: dialogGroup.count,
      startedAt: new Date().toISOString()
    };
    saveActiveReviewOperation(operation);
    setActiveOperation(operation);
    setDialogGroup(null);
    await runOperation(operation);
  }

  if (accessRequired) {
    return (
      <section className="admin-gate" aria-labelledby="admin-title">
        <div className="admin-gate__symbol" aria-hidden="true">검수</div>
        <span className="eyebrow">파일럿 소유자 전용</span>
        <h2 id="admin-title">혜택 변경 검수함</h2>
        <p>이메일 OTP 대신 공유 앱 주소와 분리된 관리자 암호를 사용합니다.</p>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <form onSubmit={unlockAdmin}>
          <label className="review-confirmation" htmlFor="pilot-admin-access">
            <span>관리자 암호</span>
            <input id="pilot-admin-access" type="password" autoFocus autoComplete="current-password" value={accessInput} onChange={(event) => setAccessInput(event.target.value)} />
          </label>
          <button className="primary-button" type="submit" disabled={loading || !accessInput.trim()}>{loading ? "확인 중…" : "검수함 열기"}</button>
        </form>
        <small>암호는 현재 브라우저 탭에만 보관됩니다. 일반 사용자에게 전달하지 마세요.</small>
      </section>
    );
  }

  return (
    <section className="admin-panel" aria-labelledby="admin-title">
      <div className="section-heading">
        <div>
          <span className="eyebrow">원천별 안전 검수</span>
          <h2 id="admin-title">승인 대기 {totalPending.toLocaleString("ko-KR")}건</h2>
        </div>
        <button className="secondary-button" type="button" disabled={loading || Boolean(busyOperationId)} onClick={() => void loadSummary()}>
          {loading ? "집계 확인 중…" : "집계 새로고침"}
        </button>
      </div>

      <div className="admin-rule" role="note">
        <strong>파일럿 관리자 암호 사용 중</strong>
        <span>이메일 OTP 없이 현재 탭에서만 검수 권한을 유지합니다. 공유 앱 주소와 관리자 암호를 함께 전달하지 마세요.</span>
      </div>

      <div className="admin-rule admin-rule--locked" role="note">
        <strong>승인과 게시는 분리되어 있습니다</strong>
        <span>검수 승인 후 아래 게시 영역에서 원천과 건수를 다시 확인해야 실제 서비스 데이터와 Amplify 배포가 바뀝니다.</span>
      </div>

      {activeOperation ? (
        <section className="review-operation" aria-labelledby="review-operation-title">
          <div className="review-operation__heading">
            <div>
              <span className="tag">작업 UUID 유지</span>
              <strong id="review-operation-title">{activeOperation.label} 일괄 승인</strong>
            </div>
            <span>{progressPercent(activeOperation)}%</span>
          </div>
          <progress max={activeOperation.expectedCount} value={activeOperation.approvedCount}>
            {progressPercent(activeOperation)}%
          </progress>
          <p aria-live="polite">
            {activeOperation.approvedCount.toLocaleString("ko-KR")}건 승인 · {activeOperation.remainingCount.toLocaleString("ko-KR")}건 남음
          </p>
          <button
            className="primary-button"
            type="button"
            disabled={busyOperationId === activeOperation.operationId}
            onClick={() => void runOperation(activeOperation)}
          >
            {busyOperationId === activeOperation.operationId ? "100건씩 안전하게 처리 중…" : "같은 작업으로 계속"}
          </button>
        </section>
      ) : null}

      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {notice ? <p className="form-message" role="status">{notice}</p> : null}
      {unclassifiedCount > 0 ? (
        <p className="review-ineligible" role="alert">
          원천을 안전하게 분류하지 못한 변경 {unclassifiedCount.toLocaleString("ko-KR")}건은 일괄 승인에서 제외했습니다. 단건 검수가 필요합니다.
        </p>
      ) : null}

      <div className="admin-operations">
        <AdminIngestionPanel onCompleted={loadSummary} />
        <AdminPublishPanel onPublished={loadSummary} refreshKey={publishRefresh} />
        <AdminOrdinanceSummaryPanel onCompleted={loadSummary} />
      </div>

      <div className="review-source-list" aria-busy={loading}>
        {REVIEW_SOURCES.map((source) => {
          const sourceGroups = groups.filter((group) => group.source === source);
          const sourceCount = sourceGroups.reduce((total, group) => total + group.count, 0);
          const meta = SOURCE_META[source];
          return (
            <article className="review-source-card" key={source} aria-labelledby={`review-source-${source}`}>
              <header className="review-source-card__header">
                <span className="review-source-card__symbol" aria-hidden="true">{meta.symbol}</span>
                <div>
                  <h3 id={`review-source-${source}`}>{meta.label}</h3>
                  <p>{meta.description}</p>
                </div>
                <strong>{sourceCount.toLocaleString("ko-KR")}건</strong>
              </header>

              {sourceGroups.length ? (
                <div className="review-batch-list">
                  {sourceGroups.map((group) => (
                    <section className="review-batch" key={`${group.source}-${group.detectedAt}-${group.fingerprint}`}>
                      <div className="review-batch__heading">
                        <div>
                          <span>수집 기준</span>
                          <time dateTime={group.detectedAt}>{formatDate(group.detectedAt)}</time>
                        </div>
                        <span className={`tag ${group.eligible ? "tag--safe" : "tag--danger"}`}>
                          {group.eligible ? (group.approvalKind === "AI_SUMMARY" ? "AI 정제 일괄 검수" : "초기 신규 데이터") : "개별 검수 필요"}
                        </span>
                      </div>

                      <dl className="review-counts">
                        <div><dt>신규</dt><dd>{group.actionCounts.ADD.toLocaleString("ko-KR")}</dd></div>
                        <div><dt>수정</dt><dd>{group.actionCounts.UPDATE.toLocaleString("ko-KR")}</dd></div>
                        <div><dt>삭제</dt><dd>{group.actionCounts.DELETE.toLocaleString("ko-KR")}</dd></div>
                        <div><dt>고위험</dt><dd>{group.riskCounts.HIGH.toLocaleString("ko-KR")}</dd></div>
                        <div><dt>저위험</dt><dd>{group.riskCounts.LOW.toLocaleString("ko-KR")}</dd></div>
                      </dl>

                      <div className="review-samples" aria-label={`${group.label} 표본 ${group.samples.length}건`}>
                        <strong>승인 전 표본</strong>
                        {group.samples.map((change) => {
                          const benefit = currentBenefit(change);
                          return (
                            <article key={change.id}>
                              <div>
                                <span>{change.action === "ADD" ? "신규" : change.action === "UPDATE" ? "수정" : "삭제"}</span>
                                <strong>{benefit?.title ?? change.benefitId}</strong>
                                <small>{benefit?.provider ?? "제공기관 미상"}</small>
                              </div>
                              {benefit?.source.url ? (
                                <a href={reviewSourceUrl(benefit)} target="_blank" rel="noreferrer" aria-label={`${benefit.title} 공식 원문 새 창에서 확인`}>
                                  원문 ↗
                                </a>
                              ) : <span>원문 없음</span>}
                            </article>
                          );
                        })}
                      </div>

                      <button
                        className="secondary-button review-batch__view-all"
                        type="button"
                        onClick={() => openReviewList(group)}
                      >
                        전체 {group.count.toLocaleString("ko-KR")}건 검토
                      </button>

                      {group.eligible ? (
                        <button
                          className="approve-button review-batch__approve"
                          type="button"
                          disabled={Boolean(activeOperation) || Boolean(busyOperationId)}
                          onClick={() => openConfirmation(group)}
                        >
                          {group.label} {group.count.toLocaleString("ko-KR")}건 일괄 승인
                        </button>
                      ) : (
                        <p className="review-ineligible" role="note">{group.ineligibleReason} 전체 검토에서 확인한 항목을 선택해 승인할 수 있습니다.</p>
                      )}
                    </section>
                  ))}
                </div>
              ) : (
                <div className="review-source-card__empty">
                  <span aria-hidden="true">✓</span>
                  <p><strong>대기 중인 변경 없음</strong>이 원천의 다음 수집 결과를 기다리고 있습니다.</p>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {reviewListGroup ? (
        <div className="review-dialog-backdrop">
          <section
            className="review-dialog review-list-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="review-list-title"
            aria-describedby="review-list-description"
          >
            <button className="review-dialog__close" type="button" aria-label="전체 검수 목록 닫기" disabled={approvingSelected} onClick={closeReviewList}>×</button>
            <span className="eyebrow">{REVIEW_PAGE_SIZE}건씩 빠르게 확인</span>
            <h3 id="review-list-title">{reviewListGroup.label} 전체 검수</h3>
            <p id="review-list-description">상세와 공식 원문을 확인한 뒤 승인할 항목을 선택하세요.</p>

            {selectedResult ? <p role="status">{selectedResult}</p> : null}
            {reviewListError ? <p className="form-error" role="alert">{reviewListError}</p> : null}
            {reviewListLoading && !reviewPage ? <p className="review-list__status" role="status">목록을 불러오는 중…</p> : null}
            {reviewPage ? (
              <>
                <div className="review-list__selection">
                  <button className="secondary-button" type="button" disabled={selectionLocked || confirmSelected || !reviewPage.items.length}
                    onClick={() => setSelectedIds(selectedChanges.length === reviewPage.items.length ? [] : reviewPage.items.map((change) => change.id))}>
                    {selectedChanges.length && selectedChanges.length === reviewPage.items.length ? "이 페이지 선택 해제" : "이 페이지 전체 선택"}
                  </button>
                  <button className="primary-button" type="button" disabled={selectionLocked || confirmSelected || !selectedChanges.length}
                    onClick={() => setConfirmSelected(true)}>
                    선택 {selectedChanges.length}건 승인
                  </button>
                </div>
                {confirmSelected ? (
                  <div className="review-list__confirmation">
                    <p>확인한 {selectedChanges.length}건을 승인할까요?{selectedDeleteCount ? ` 삭제 ${selectedDeleteCount}건이 포함됩니다.` : ""} 공개 반영은 게시 화면에서 진행합니다.</p>
                    <div className="review-list__selection">
                      <button className="secondary-button" type="button" disabled={approvingSelected} onClick={() => setConfirmSelected(false)}>취소</button>
                      <button className="approve-button" type="button" disabled={approvingSelected} onClick={() => void approveSelectedChanges()}>
                        {approvingSelected ? "승인 중…" : `${selectedChanges.length}건 승인 확정`}
                      </button>
                    </div>
                  </div>
                ) : null}
                <div className="review-list__range" aria-live="polite">
                  <strong>
                    {reviewPage.items.length ? (reviewPageIndex * REVIEW_PAGE_SIZE + 1).toLocaleString("ko-KR") : "0"}–
                    {(reviewPageIndex * REVIEW_PAGE_SIZE + reviewPage.items.length).toLocaleString("ko-KR")}
                  </strong>
                  <span>/ {reviewPage.total.toLocaleString("ko-KR")}건</span>
                </div>
                <div className="review-list" role="list" aria-busy={reviewListLoading}>
                  {reviewPage.items.map((change) => {
                    const benefit = currentBenefit(change);
                    return (
                      <article key={change.id} role="listitem">
                        <input className="review-list__checkbox" type="checkbox" aria-label={`${benefit?.title ?? change.benefitId} 선택`}
                          checked={selectedIds.includes(change.id)} disabled={selectionLocked || confirmSelected}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setSelectedIds((current) => checked ? [...current, change.id] : current.filter((id) => id !== change.id));
                          }} />
                        <div>
                          <span>{change.action === "ADD" ? "신규" : change.action === "UPDATE" ? "수정" : "삭제"}</span>
                          <strong>{benefit?.title ?? change.benefitId}</strong>
                          <small>{benefit?.provider ?? "제공기관 미상"}</small>
                        </div>
                        <div className="review-list__actions">
                          <button
                            className="secondary-button"
                            type="button"
                            disabled={Boolean(detailLoadingId) || approvingSelected}
                            onClick={() => void openReviewDetail(change.id)}
                          >
                            {detailLoadingId === change.id ? "불러오는 중…" : benefit?.summaryProvenance ? "AI 핵심 보기" : "검수 상세"}
                          </button>
                          {benefit?.source.url ? (
                            <a href={reviewSourceUrl(benefit)} target="_blank" rel="noreferrer" aria-label={`${benefit.title} 공식 원문 새 창에서 확인`}>원문 ↗</a>
                          ) : <span>원문 없음</span>}
                        </div>
                      </article>
                    );
                  })}
                </div>
                <nav className="review-list__pagination" aria-label="전체 검수 목록 페이지">
                  <button className="secondary-button" type="button" disabled={reviewListLoading || approvingSelected || confirmSelected || reviewPageIndex === 0} onClick={previousReviewPage}>이전 {REVIEW_PAGE_SIZE}건</button>
                  <span>{reviewPageIndex + 1}페이지</span>
                  <button className="secondary-button" type="button" disabled={reviewListLoading || approvingSelected || confirmSelected || !reviewPage.nextCursor} onClick={nextReviewPage}>다음 {REVIEW_PAGE_SIZE}건</button>
                </nav>
              </>
            ) : null}
          </section>
        </div>
      ) : null}

      {detailChange ? <AdminReviewDetail change={detailChange} onClose={() => setDetailChange(null)} /> : null}

      {dialogGroup ? (
        <div className="review-dialog-backdrop">
          <section
            className="review-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="review-dialog-title"
            aria-describedby="review-dialog-description"
          >
            <button className="review-dialog__close" type="button" aria-label="일괄 승인 창 닫기" onClick={() => setDialogGroup(null)}>×</button>
            <span className="eyebrow">되돌리기 전 재검수 필요</span>
            <h3 id="review-dialog-title">{dialogGroup.label} {dialogGroup.count.toLocaleString("ko-KR")}건 승인</h3>
            <p id="review-dialog-description">
              서버가 원천·수집시각·건수·지문을 다시 확인한 뒤 최대 99건씩 안전하게 처리합니다. AI 정제 결과도 동일하게 100건씩 처리하며, 이 승인은 게시를 시작하지 않습니다.
            </p>
            <form onSubmit={beginBulkReview}>
              <label className="review-acknowledgement">
                <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
                <span>표본과 핵심 정제 내용을 확인했으며, 이 검수 그룹 전체를 같은 기준으로 승인함을 이해했습니다.</span>
              </label>
              <label className="review-confirmation" htmlFor="review-confirmation-input">
                <span>아래 문구를 정확히 입력하세요.</span>
                <code>{dialogGroup.confirmationPhrase}</code>
                <input
                  id="review-confirmation-input"
                  aria-label="확인 문구 입력"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </label>
              <div className="review-dialog__actions">
                <button className="secondary-button" type="button" onClick={() => setDialogGroup(null)}>취소</button>
                <button
                  className="approve-button"
                  type="submit"
                  disabled={!acknowledged || confirmation !== dialogGroup.confirmationPhrase}
                >
                  {dialogGroup.count.toLocaleString("ko-KR")}건 승인 시작
                </button>
              </div>
            </form>
          </section>
        </div>
      ) : null}
    </section>
  );
}

"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { type BillingEntryRow } from "../../../lib/types/billing";
import {
  applyDraftImagesToRows,
  clearBillingDraft,
  readBillingDraftImages,
  pruneOversizedBillingDrafts,
  readBillingDraftRows,
  writeBillingDraftImages,
  writeBillingDraftRows
} from "../../../lib/billing/draft-storage";
import { ACTIVE_ENTRY_MONTH_KEY } from "../../../lib/constants/months";
import {
  billingTypeNeedsMeterReading,
  isFreeWithoutReading,
  isReadingComplete
} from "../../../lib/billing/billing-types";
import {
  linkEntryPlaces,
  readEntryPlace,
  saveEntryPlace,
  type PlaceChoice
} from "../../../lib/billing/entry-places";
import {
  METER_PHOTO_MAX_EDGE,
  METER_PHOTO_QUALITY,
  METER_PHOTO_TARGET_BYTES,
  parseMeterPhotoRef
} from "../../../lib/billing/meter-photos";
import { uploadMeterPhoto } from "../../../lib/billing/meter-photo-upload";
import { formatLbp } from "../../../lib/format";
import { blobToDataUrl, dataUrlToBlob, shrinkPhoto } from "../../../lib/images/shrink-photo";
import { useAvailableMonths } from "../../../lib/hooks/use-available-months";
import { AppShell } from "../../_components/app-shell";
import { PlaceSelect } from "./place-select";
import { isStationFilter, stationLabel, type StationFilter } from "../../../lib/constants/stations";
import { StationOptions } from "../../_components/station-options";

type RowErrors = {
  newCounter?: string;
  counterImageName?: string;
  obligatoryLinkedToCustomerNumber?: string;
  proposedFixedMonthlyAmount?: string;
};

type ReviewRowFeedback = {
  state: "approved" | "changes_needed";
  note?: string;
};

type SubmittedRowBaseline = {
  previousCounter: number;
  newCounter?: number;
  counterImageName?: string;
  billingType: BillingEntryRow["billingType"];
  isMonitor: boolean;
  obligatoryLinkedToCustomerNumber?: string;
  proposedFixedMonthlyAmount?: number;
  proposedFixedMonthlyNote?: string;
};

type BatchReviewItem = {
  customerNumber: string;
  reviewState?: "approved" | "changes_needed";
  reviewNote?: string;
};

/** Where a photo picked on this device stands. A row with no entry here has nothing in progress. */
type PhotoSendState = {
  status: "sending" | "failed" | "unreadable";
  message?: string;
};

const METER_PHOTO_SHRINK = {
  maxEdge: METER_PHOTO_MAX_EDGE,
  quality: METER_PHOTO_QUALITY,
  targetBytes: METER_PHOTO_TARGET_BYTES
};

/** The server did not answer: said instead of anything that would sound like the entries are gone. */
const NOT_LOADED_MESSAGE =
  "The page could not load. What you entered is kept on this device. Check the internet, then reload the page.";
const NOT_SENT_MESSAGE =
  "No answer from the server. Your readings are kept on this device. Check the internet, then press Submit For Review again.";

function toImageHref(value?: string) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (raw.startsWith("data:image/")) return raw;
  if (raw.startsWith("http://") || raw.startsWith("https://")) return raw;
  if (raw.startsWith("/")) return raw;
  if (raw.startsWith("uploads/")) return "";
  return "";
}

/**
 * What to show for a row's photo: the copy still on this device, else the saved
 * one. Empty when there is no real photo (a bare file name is not a photo).
 */
function photoHref(unsentPhoto: string | undefined, counterImageName?: string) {
  if (unsentPhoto && unsentPhoto.startsWith("data:image/")) return unsentPhoto;
  return toImageHref(counterImageName);
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function BillingEntryContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [monthKey, setMonthKey] = useState(ACTIVE_ENTRY_MONTH_KEY);
  const months = useAvailableMonths();
  const [regionFilter, setRegionFilter] = useState<StationFilter>("all");
  // Which customers of the station are on screen. Never what is saved or submitted.
  const [buildingChoice, setBuildingChoice] = useState<PlaceChoice>(null);
  const [boxChoice, setBoxChoice] = useState<PlaceChoice>(null);
  const [rows, setRows] = useState<BillingEntryRow[]>([]);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [banner, setBanner] = useState<string>("");
  const [isHydrated, setIsHydrated] = useState(false);
  const skipNextSaveRef = useRef(false);
  const [serverCurrentStatus, setServerCurrentStatus] = useState<string | null>(null);
  const [currentBatchId, setCurrentBatchId] = useState<string | null>(null);
  const [batchReviewItems, setBatchReviewItems] = useState<BatchReviewItem[] | null>(null);
  const [reviewFeedback, setReviewFeedback] = useState<Record<string, ReviewRowFeedback>>({});
  // Photos picked on this device that are not on the server yet (shrunk, as data URLs).
  // Once a photo is sent, the row keeps its address instead and the copy here is dropped.
  const [counterImageDataByRowId, setCounterImageDataByRowId] = useState<Record<string, string>>({});
  const [photoSendByRowId, setPhotoSendByRowId] = useState<Record<string, PhotoSendState>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [imageModalSrc, setImageModalSrc] = useState<string>("");
  const [submittedBaselineByRowId, setSubmittedBaselineByRowId] = useState<
    Record<string, SubmittedRowBaseline>
  >({});
  const [validatedFixRows, setValidatedFixRows] = useState<Record<string, boolean>>({});
  const [proposingFixRows, setProposingFixRows] = useState<Record<string, boolean>>({});

  const periodKey = `${monthKey}|${regionFilter}`;
  // Photos are sent one at a time. A send that ends after its row got another
  // photo, or after another month or region was opened, is ignored.
  const periodKeyRef = useRef(periodKey);
  periodKeyRef.current = periodKey;
  // The month and region whose rows are on screen. Until they are loaded, what
  // is on screen belongs to nothing (or to the period just left) and must not
  // be saved as this period's draft: that would wipe the real one.
  const loadedPeriodKeyRef = useRef<string | null>(null);
  const photoQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const photoTicketByRowIdRef = useRef<Record<string, number>>({});
  const photoJobByRowIdRef = useRef<Record<string, { dataUrl: string; job: Promise<string | null> }>>({});

  /**
   * Sends one photo kept on this device, after the ones already waiting. Gives
   * the saved address, or null when it was not sent (the reason is then shown
   * on the row, and the photo stays on this device).
   */
  const sendRowPhoto = useCallback(
    (rowId: string, dataUrl: string): Promise<string | null> => {
      const running = photoJobByRowIdRef.current[rowId];
      if (running && running.dataUrl === dataUrl) return running.job;

      const sentFor = { monthKey, regionCode: regionFilter, periodKey: `${monthKey}|${regionFilter}` };
      const ticket = (photoTicketByRowIdRef.current[rowId] ?? 0) + 1;
      photoTicketByRowIdRef.current[rowId] = ticket;
      const stillWanted = () =>
        photoTicketByRowIdRef.current[rowId] === ticket && periodKeyRef.current === sentFor.periodKey;

      setPhotoSendByRowId((prev) => ({ ...prev, [rowId]: { status: "sending" } }));
      const job = photoQueueRef.current.then(async () => {
        if (!stillWanted()) return null;
        try {
          // A photo kept by an older version of this page is still full size.
          const shrunk = await shrinkPhoto(dataUrlToBlob(dataUrl), METER_PHOTO_SHRINK);
          const ref = await uploadMeterPhoto({
            monthKey: sentFor.monthKey,
            regionCode: sentFor.regionCode,
            photo: shrunk.blob
          });
          if (!stillWanted()) return null;
          setRows((prev) => prev.map((row) => (row.id === rowId ? { ...row, counterImageName: ref } : row)));
          setCounterImageDataByRowId((prev) => withoutKey(prev, rowId));
          setPhotoSendByRowId((prev) => withoutKey(prev, rowId));
          return ref;
        } catch (error) {
          if (stillWanted()) {
            const message = error instanceof Error ? error.message : "The photo was not sent.";
            setPhotoSendByRowId((prev) => ({ ...prev, [rowId]: { status: "failed", message } }));
          }
          return null;
        } finally {
          if (photoJobByRowIdRef.current[rowId]?.job === job) delete photoJobByRowIdRef.current[rowId];
        }
      });
      photoJobByRowIdRef.current[rowId] = { dataUrl, job };
      photoQueueRef.current = job;
      return job;
    },
    [monthKey, regionFilter]
  );

  const [entryWindowOpen, setEntryWindowOpen] = useState(false);
  const [unlockDateLabel, setUnlockDateLabel] = useState("");
  const [lockDateLabel, setLockDateLabel] = useState("");
  const [lockCheckFailed, setLockCheckFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/settings/billing-lock?month=${encodeURIComponent(monthKey)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to check entry lock.");
        const payload = (await response.json()) as {
          isOpen?: boolean;
          unlockDateLabel?: string;
          lockDateLabel?: string;
        };
        if (cancelled) return;
        setEntryWindowOpen(Boolean(payload.isOpen));
        setUnlockDateLabel(payload.unlockDateLabel ?? "");
        setLockDateLabel(payload.lockDateLabel ?? "");
        setLockCheckFailed(false);
      })
      .catch(() => {
        if (cancelled) return;
        setEntryWindowOpen(false);
        setUnlockDateLabel("");
        setLockDateLabel("");
        setLockCheckFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [monthKey]);

  const isChangesRequested = serverCurrentStatus === "changes_requested";
  const derivedStatus = serverCurrentStatus;
  // A month the manager has sent back for changes stays editable and
  // re-submittable by the employee even after its calendar window has closed
  // (the submissions API has the matching server-side carve-out). Every other
  // month is governed purely by the rolling entry window.
  const entryUnlockedForEdit = entryWindowOpen || isChangesRequested;
  const windowLabel =
    unlockDateLabel && lockDateLabel ? `${unlockDateLabel} to ${lockDateLabel}` : "the scheduled window";
  const isCurrentPeriodSubmitted =
    regionFilter !== "all" &&
    !isChangesRequested &&
    (derivedStatus === "pending_review" || derivedStatus === "approved_posted");

  const visibleRows = useMemo(
    () => rows.filter((row) => regionFilter === "all" || row.regionCode === regionFilter),
    [rows, regionFilter]
  );

  const rowErrors = useMemo(() => {
    const result: Record<string, RowErrors> = {};
    for (const row of visibleRows) {
      // Free customers: the reading is optional, unless one was already submitted for this month.
      if (isFreeWithoutReading(row) && submittedBaselineByRowId[row.id]?.newCounter === undefined) {
        continue;
      }
      const errors: RowErrors = {};
      // Flat-charge customers (fixed-monthly / amp-only) bill the same amount
      // every month, so entry collects no counter reading or photo for them.
      if (billingTypeNeedsMeterReading(row.billingType)) {
        if (row.newCounter === undefined || Number.isNaN(row.newCounter)) {
          errors.newCounter = "New counter is required.";
        } else if (row.newCounter < row.previousCounter) {
          errors.newCounter = "New counter must be greater than or equal to previous counter.";
        }
        if (!photoHref(counterImageDataByRowId[row.id], row.counterImageName)) {
          errors.counterImageName = "Exactly one counter image is required.";
        }
      }
      if (row.isMonitor && !row.isFreeCustomer && !row.obligatoryLinkedToCustomerNumber) {
        errors.obligatoryLinkedToCustomerNumber =
          "Monitor customers must be linked to one obligatory customer.";
      }
      if (
        row.billingType === "fixed-monthly" &&
        row.proposedFixedMonthlyAmount !== undefined &&
        !(Number.isFinite(row.proposedFixedMonthlyAmount) && row.proposedFixedMonthlyAmount > 0)
      ) {
        errors.proposedFixedMonthlyAmount = "Proposed amount must be a positive number.";
      }
      if (
        errors.newCounter ||
        errors.counterImageName ||
        errors.obligatoryLinkedToCustomerNumber ||
        errors.proposedFixedMonthlyAmount
      ) {
        result[row.id] = errors;
      }
    }
    return result;
  }, [visibleRows, submittedBaselineByRowId, counterImageDataByRowId]);

  const hasErrors = Object.keys(rowErrors).length > 0;

  const places = useMemo(
    () =>
      linkEntryPlaces(visibleRows, { building: buildingChoice, box: boxChoice }, (row) =>
        Boolean(rowErrors[row.id])
      ),
    [visibleRows, buildingChoice, boxChoice, rowErrors]
  );
  const { shownRows } = places;
  const isFilteredByPlace = places.building !== null || places.box !== null;
  const unfinishedNotShown =
    Object.keys(rowErrors).length - shownRows.filter((row) => rowErrors[row.id]).length;
  // Said when saving or submitting is refused: what is missing may not be on screen.
  const notShownHint =
    unfinishedNotShown > 0
      ? ` ${unfinishedNotShown} unfinished customer${unfinishedNotShown === 1 ? " is" : "s are"} not in the building or box shown: press Show all at the top, the lists give the number left in each.`
      : "";

  function showAllPlaces() {
    setBuildingChoice(null);
    setBoxChoice(null);
  }

  const completedRows = shownRows.filter((row) => {
    if (!isReadingComplete(row)) return false;
    if (
      billingTypeNeedsMeterReading(row.billingType) &&
      !isFreeWithoutReading(row) &&
      !photoHref(counterImageDataByRowId[row.id], row.counterImageName)
    ) {
      return false;
    }
    if (row.isMonitor && !row.isFreeCustomer && !row.obligatoryLinkedToCustomerNumber) return false;
    return true;
  }).length;

  function normalizeCustomerNumber(value?: string) {
    return String(value ?? "")
      .trim()
      .toLowerCase();
  }

  function getRowPreviewImage(rowId: string, counterImageName?: string) {
    return photoHref(counterImageDataByRowId[rowId], counterImageName);
  }

  useEffect(() => {
    const qMonth = searchParams.get("month");
    const qRegion = searchParams.get("region");
    const openedMonth = qMonth && /^\d{4}-\d{2}$/.test(qMonth) ? qMonth : ACTIVE_ENTRY_MONTH_KEY;
    setMonthKey(openedMonth);
    // Back to where the person was before a reload. A station named in the address comes first.
    const lastPlace = readEntryPlace(openedMonth);
    const openedRegion = isStationFilter(qRegion) ? qRegion : lastPlace?.region;
    if (isStationFilter(openedRegion)) {
      const samePlace = lastPlace?.region === openedRegion;
      setRegionFilter(openedRegion);
      setBuildingChoice(samePlace ? (lastPlace?.building ?? null) : null);
      setBoxChoice(samePlace ? (lastPlace?.box ?? null) : null);
    }
    pruneOversizedBillingDrafts();
    setIsHydrated(true);
  }, [searchParams]);

  useEffect(() => {
    if (!isHydrated) return;
    saveEntryPlace({ monthKey, region: regionFilter, building: buildingChoice, box: boxChoice });
  }, [isHydrated, monthKey, regionFilter, buildingChoice, boxChoice]);

  useEffect(() => {
    if (!isHydrated || regionFilter === "all") {
      setServerCurrentStatus(null);
      setCurrentBatchId(null);
      return;
    }
    fetch(`/api/billing/batches?month=${monthKey}&region=${regionFilter}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load server workflow status.");
        const payload = (await response.json()) as { batches: Array<{ id: string; status: string }> };
        const first = payload.batches?.[0];
        setServerCurrentStatus(first?.status ?? null);
        setCurrentBatchId(first?.id ?? null);
      })
      .catch(() => {
        setServerCurrentStatus(null);
        setCurrentBatchId(null);
      });
  }, [isHydrated, monthKey, regionFilter]);

  useEffect(() => {
    if (!isHydrated || regionFilter === "all") {
      setBatchReviewItems(null);
      setReviewFeedback({});
      return;
    }
    if (serverCurrentStatus !== "changes_requested" || !currentBatchId) {
      setBatchReviewItems(null);
      setReviewFeedback({});
      return;
    }
    let cancelled = false;
    fetch(`/api/billing/batches/${currentBatchId}?includeImages=0`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load manager review.");
        return response.json() as Promise<{
          items: Array<{
            customerNumber: string;
            reviewState?: "approved" | "changes_needed";
            reviewNote?: string;
          }>;
        }>;
      })
      .then((payload) => {
        if (cancelled) return;
        const items = (payload.items ?? []).map((item) => ({
          customerNumber: item.customerNumber,
          reviewState: item.reviewState,
          reviewNote: item.reviewNote
        }));
        setBatchReviewItems(items);
      })
      .catch(() => {
        if (!cancelled) {
          setBatchReviewItems(null);
          setReviewFeedback({});
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isHydrated, regionFilter, serverCurrentStatus, currentBatchId]);

  useEffect(() => {
    if (!batchReviewItems?.length) {
      setReviewFeedback({});
      return;
    }
    const map: Record<string, ReviewRowFeedback> = {};
    for (const item of batchReviewItems) {
      if (!item.reviewState) continue;
      const customerKey = normalizeCustomerNumber(item.customerNumber);
      if (!customerKey) continue;
      map[customerKey] = {
        state: item.reviewState,
        note: item.reviewNote
      };
    }
    setReviewFeedback(map);
  }, [rows, batchReviewItems]);

  useEffect(() => {
    if (!isHydrated) return;
    loadedPeriodKeyRef.current = null;
    if (regionFilter === "all") {
      setRows([]);
      setCounterImageDataByRowId({});
      setPhotoSendByRowId({});
      setSubmittedBaselineByRowId({});
      setValidatedFixRows({});
      return;
    }
    if (!entryUnlockedForEdit) {
      skipNextSaveRef.current = true;
      setRows([]);
      setCounterImageDataByRowId({});
      setPhotoSendByRowId({});
      setSubmittedBaselineByRowId({});
      setValidatedFixRows({});
      setSubmitAttempted(false);
      setBanner(
        lockCheckFailed
          ? NOT_LOADED_MESSAGE
          : `Entry for ${monthKey} is closed by the billing calendar (window ${windowLabel}).`
      );
      return;
    }

    const parsedDraftRows = readBillingDraftRows(monthKey, regionFilter) ?? [];
    const loadedPeriodKey = `${monthKey}|${regionFilter}`;

    Promise.all([
      fetch(`/api/billing/entry-rows?month=${monthKey}&region=${regionFilter}`),
      serverCurrentStatus === "changes_requested"
        ? fetch(`/api/billing/submissions?month=${monthKey}&region=${regionFilter}`)
        : Promise.resolve(null)
    ])
      .then(async ([entryRowsResponse, submissionResponse]) => {
        if (!entryRowsResponse.ok) throw new Error("Failed to load starter rows.");
        const payload = (await entryRowsResponse.json()) as { rows: BillingEntryRow[] };
        const starterRows = (payload.rows ?? []).map((r) => ({
          ...r,
          newCounter: undefined,
          counterImageName: undefined
        }));
        let submittedByCustomerNumber = new Map<
          string,
          {
            previousCounter: number;
            newCounter: number;
            counterImageName?: string;
            proposedFixedMonthlyAmount?: number;
            proposedFixedMonthlyNote?: string;
          }
        >();
        if (submissionResponse && submissionResponse.ok) {
          const submittedPayload = (await submissionResponse.json()) as {
            rows?: Array<{
              customerNumber: string;
              previousCounter: number;
              newCounter: number;
              counterImageName?: string;
              proposedFixedMonthlyAmount?: number;
              proposedFixedMonthlyNote?: string;
            }>;
          };
          submittedByCustomerNumber = new Map(
            (submittedPayload.rows ?? []).map((r) => [
              r.customerNumber,
              {
                previousCounter: Number(r.previousCounter),
                newCounter: Number(r.newCounter),
                counterImageName: r.counterImageName,
                proposedFixedMonthlyAmount: r.proposedFixedMonthlyAmount,
                proposedFixedMonthlyNote: r.proposedFixedMonthlyNote
              }
            ])
          );
        }
        const draftById = new Map(parsedDraftRows.map((row) => [row.id, row]));
        const mergedRows = starterRows.map((starter) => {
          const fromSubmitted = submittedByCustomerNumber.get(starter.customerNumber);
          const draft = draftById.get(starter.id);
          const base =
            fromSubmitted && serverCurrentStatus === "changes_requested"
              ? {
                  ...starter,
                  previousCounter: fromSubmitted.previousCounter,
                  newCounter: fromSubmitted.newCounter,
                  counterImageName: fromSubmitted.counterImageName,
                  proposedFixedMonthlyAmount: fromSubmitted.proposedFixedMonthlyAmount,
                  proposedFixedMonthlyNote: fromSubmitted.proposedFixedMonthlyNote
                }
              : starter;
          if (!draft) return base;
          return {
            ...base,
            customerName: draft.customerName,
            customerNumber: draft.customerNumber,
            previousCounter: draft.previousCounter,
            billingType: draft.billingType,
            isMonitor: draft.isMonitor,
            obligatoryLinkedToCustomerNumber: draft.obligatoryLinkedToCustomerNumber,
            newCounter: draft.newCounter,
            counterImageName: draft.counterImageName,
            proposedFixedMonthlyAmount: draft.proposedFixedMonthlyAmount ?? base.proposedFixedMonthlyAmount,
            proposedFixedMonthlyNote: draft.proposedFixedMonthlyNote ?? base.proposedFixedMonthlyNote
          };
        });
        const draftOnlyRows = parsedDraftRows.filter((draft) => !starterRows.some((s) => s.id === draft.id));
        const mapped = [...mergedRows, ...draftOnlyRows];
        const nextBaselineByRowId: Record<string, SubmittedRowBaseline> = {};
        if (serverCurrentStatus === "changes_requested") {
          for (const row of mapped) {
            nextBaselineByRowId[row.id] = {
              previousCounter: row.previousCounter,
              newCounter: row.newCounter,
              counterImageName: row.counterImageName,
              billingType: row.billingType,
              isMonitor: row.isMonitor,
              obligatoryLinkedToCustomerNumber: row.obligatoryLinkedToCustomerNumber,
              proposedFixedMonthlyAmount: row.proposedFixedMonthlyAmount,
              proposedFixedMonthlyNote: row.proposedFixedMonthlyNote
            };
          }
        }
        const draftImages = await readBillingDraftImages(monthKey, regionFilter);
        // Another month or region was opened while this one was loading: drop this answer.
        if (periodKeyRef.current !== loadedPeriodKey) return;
        const mappedWithDraftImages = applyDraftImagesToRows(mapped, draftImages);
        loadedPeriodKeyRef.current = loadedPeriodKey;
        skipNextSaveRef.current = true;
        setRows(mappedWithDraftImages);
        setCounterImageDataByRowId(draftImages);
        setPhotoSendByRowId({});
        // Photos left on this device by an earlier visit (no connection, page closed) go out now.
        for (const row of mappedWithDraftImages) {
          const pending = draftImages[row.id];
          if (pending) void sendRowPhoto(row.id, pending);
        }
        setSubmittedBaselineByRowId(nextBaselineByRowId);
        setValidatedFixRows({});
        setSubmitAttempted(false);
        if (mapped.length === 0) {
          setBanner(`No customers found for ${monthKey} / ${stationLabel(regionFilter)}.`);
        } else if (parsedDraftRows.length > 0) {
          setBanner(
            `Loaded saved draft for ${monthKey} / ${stationLabel(regionFilter)} and refreshed latest customer rows.`
          );
        } else {
          setBanner(
            `Previous counters auto-loaded for ${monthKey} / ${stationLabel(regionFilter)}. Enter current month counters.`
          );
        }
      })
      .catch(() => {
        if (periodKeyRef.current !== loadedPeriodKey) return;
        skipNextSaveRef.current = true;
        setRows([]);
        setCounterImageDataByRowId({});
        setPhotoSendByRowId({});
        setSubmittedBaselineByRowId({});
        setValidatedFixRows({});
        setBanner(NOT_LOADED_MESSAGE);
      });
  }, [
    entryUnlockedForEdit,
    isHydrated,
    lockCheckFailed,
    monthKey,
    regionFilter,
    windowLabel,
    serverCurrentStatus,
    sendRowPhoto
  ]);

  useEffect(() => {
    if (!isHydrated || regionFilter === "all") return;
    if (loadedPeriodKeyRef.current !== `${monthKey}|${regionFilter}`) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    const saved = writeBillingDraftRows(monthKey, regionFilter, rows);
    if (!saved) {
      setBanner(
        "Could not save draft counters locally (browser storage full). Submit when ready or clear old drafts."
      );
    }
    void writeBillingDraftImages(monthKey, regionFilter, counterImageDataByRowId);
  }, [isHydrated, monthKey, regionFilter, rows, counterImageDataByRowId]);

  function updateRow(id: string, patch: Partial<BillingEntryRow>) {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
    setBanner("");
  }

  async function handleImageChange(id: string, file?: File) {
    const pickedIn = periodKey;
    if (!file) {
      photoTicketByRowIdRef.current[id] = (photoTicketByRowIdRef.current[id] ?? 0) + 1;
      updateRow(id, { counterImageName: undefined });
      setCounterImageDataByRowId((prev) => withoutKey(prev, id));
      setPhotoSendByRowId((prev) => withoutKey(prev, id));
      return;
    }
    let dataUrl: string;
    try {
      // Shrunk here, on the device, before it is kept, sent or saved.
      const shrunk = await shrinkPhoto(file, METER_PHOTO_SHRINK);
      dataUrl = await blobToDataUrl(shrunk.blob);
    } catch (error) {
      if (periodKeyRef.current !== pickedIn) return;
      const message = error instanceof Error ? error.message : "This file could not be opened as a photo.";
      // The photo the row already had, if any, stays.
      setPhotoSendByRowId((prev) => ({ ...prev, [id]: { status: "unreadable", message } }));
      return;
    }
    if (periodKeyRef.current !== pickedIn) return;
    updateRow(id, { counterImageName: file.name });
    setCounterImageDataByRowId((prev) => ({ ...prev, [id]: dataUrl }));
    void sendRowPhoto(id, dataUrl);
  }

  function saveDraftLocal() {
    if (regionFilter === "all") {
      setBanner("Choose a specific region before saving draft.");
      return;
    }
    if (isCurrentPeriodSubmitted) {
      setBanner("This month/region is already submitted for review and is locked.");
      return;
    }
    if (!entryUnlockedForEdit) {
      setBanner(`Entry for ${monthKey} is closed by the billing calendar (window ${windowLabel}).`);
      return;
    }
    if (hasErrors) {
      setSubmitAttempted(true);
      setBanner(`Cannot save draft. Fix validation errors first.${notShownHint}`);
      return;
    }
    setBanner("Draft saved locally.");
  }

  async function submitForReview() {
    if (regionFilter === "all") {
      setBanner("Choose a specific region before submitting for review.");
      return;
    }
    if (isCurrentPeriodSubmitted) {
      setBanner("This month/region is already submitted for review.");
      return;
    }
    if (!entryUnlockedForEdit) {
      setBanner(`Entry for ${monthKey} is closed by the billing calendar (window ${windowLabel}).`);
      return;
    }
    if (hasErrors) {
      setSubmitAttempted(true);
      setBanner(`Cannot submit. Complete required counters and one image per row.${notShownHint}`);
      return;
    }
    const rowsToSubmit = visibleRows.filter((row) => !isFreeWithoutReading(row));
    if (rowsToSubmit.length === 0) {
      setBanner("Nothing to submit — no readings were entered.");
      return;
    }
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      // Photos still on this device go first, one by one. The submission itself
      // then carries only their addresses, so it stays small however many rows there are.
      const sentRefByRowId: Record<string, string> = {};
      const unsent = rowsToSubmit.filter(
        (row) => billingTypeNeedsMeterReading(row.billingType) && counterImageDataByRowId[row.id]
      );
      if (unsent.length > 0) {
        let notSent = 0;
        for (const [index, row] of unsent.entries()) {
          setBanner(`Sending photos: ${index + 1} of ${unsent.length}...`);
          const ref = await sendRowPhoto(row.id, counterImageDataByRowId[row.id]);
          if (ref) sentRefByRowId[row.id] = ref;
          else notSent += 1;
        }
        if (notSent > 0) {
          setBanner(
            `${notSent} photo${notSent === 1 ? "" : "s"} could not be sent. Nothing was submitted and your readings are kept on this device. Check the connection, then press Submit For Review again.`
          );
          return;
        }
      }

      setBanner("Submitting the readings...");
      const response = await fetch("/api/billing/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          monthKey,
          regionCode: regionFilter,
          rows: rowsToSubmit.map((row) => {
            const baseline = submittedBaselineByRowId[row.id];
            const needsPhoto = billingTypeNeedsMeterReading(row.billingType);
            const savedPhoto = parseMeterPhotoRef(row.counterImageName) ? row.counterImageName : undefined;
            const photoRef = needsPhoto ? (sentRefByRowId[row.id] ?? savedPhoto) : undefined;
            return {
              ...row,
              counterImageName: photoRef,
              // The photo of the earlier submission is untouched: the server keeps the one it has
              // (photos sent before photo storage existed live inside the database and are never sent back).
              keepSubmittedCounterImage:
                needsPhoto &&
                !photoRef &&
                Boolean(baseline?.counterImageName) &&
                row.counterImageName === baseline?.counterImageName,
              previousSubmittedNewCounter: baseline?.newCounter
            };
          })
        })
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setBanner(payload.error ?? "Submit failed.");
        return;
      }

      setServerCurrentStatus("pending_review");
      await clearBillingDraft(monthKey, regionFilter);
      setBanner("Submitted to server. Opening preview...");
      router.push(`/employee/billing/preview?month=${monthKey}&region=${regionFilter}`);
    } catch (error) {
      // A browser reports a lost connection as a TypeError ("Failed to fetch", "Load failed").
      setBanner(
        error instanceof TypeError
          ? NOT_SENT_MESSAGE
          : error instanceof Error
            ? error.message
            : "Unknown submit error."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AppShell
      title="Billing Entry"
      subtitle="Design-first prototype with strict validation and one required counter image"
    >
      <div className="card">
        <div className="filters-grid entry-filters">
          <label htmlFor="monthKey">
            Month
            <select id="monthKey" value={monthKey} onChange={(e) => setMonthKey(e.target.value)}>
              {months.map((month) => (
                <option key={month} value={month}>
                  {month}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="regionFilter">
            Region
            <select
              id="regionFilter"
              value={regionFilter}
              onChange={(e) => {
                setRegionFilter(e.target.value as StationFilter);
                showAllPlaces();
              }}
            >
              <option value="all">All regions</option>
              <StationOptions />
            </select>
          </label>
          {!isCurrentPeriodSubmitted && (
            <>
              <PlaceSelect
                id="buildingFilter"
                label="Building"
                allLabel="All buildings"
                noneLabel="No building"
                options={places.buildings}
                value={places.building}
                onChange={setBuildingChoice}
              />
              <PlaceSelect
                id="boxFilter"
                label="Box"
                allLabel="All boxes"
                noneLabel="No box"
                options={places.boxes}
                value={places.box}
                onChange={setBoxChoice}
              />
            </>
          )}
        </div>
        {!isCurrentPeriodSubmitted && isFilteredByPlace && (
          <div className="filters-actions">
            <button type="button" onClick={showAllPlaces}>
              Show all
            </button>
          </div>
        )}
      </div>

      {isCurrentPeriodSubmitted && (
        <div className="card">
          <p style={{ color: "var(--warning)", margin: 0 }}>
            This month is already submitted for the selected region and cannot be edited again.
          </p>
        </div>
      )}

      {!isCurrentPeriodSubmitted && (
        <>
          {!entryUnlockedForEdit && !lockCheckFailed && (
            <div className="card">
              <p style={{ color: "var(--warning)", margin: 0 }}>
                Entry for {monthKey} is closed by the billing calendar. Window: {windowLabel}.
              </p>
            </div>
          )}
          {isChangesRequested && (
            <div className="card">
              <p style={{ color: "var(--warning)", marginTop: 0 }}>Manager requested fixes.</p>
              <div className="status-legend status-legend-page" aria-label="status color pattern explanation">
                <span className="status-legend-item success">Green: approved</span>
                <span className="status-legend-item warning">Yellow: pending review</span>
                <span className="status-legend-item changes">Orange: changes needed</span>
                <span className="status-legend-item danger">Red: draft / missing data</span>
              </div>
            </div>
          )}
          {entryUnlockedForEdit ? (
            <>
              <div className="card">
                <div className="kpi-grid">
                  <div>
                    <p className="muted">Rows in scope</p>
                    <p className="kpi-value">{shownRows.length}</p>
                  </div>
                  <div>
                    <p className="muted">Completed</p>
                    <p className="kpi-value">{completedRows}</p>
                  </div>
                  <div>
                    <p className="muted">Needs review</p>
                    <p className="kpi-value">{shownRows.length - completedRows}</p>
                  </div>
                </div>
              </div>

              {shownRows.map((row) => {
                const errors = rowErrors[row.id];
                const rowFeedback = reviewFeedback[normalizeCustomerNumber(row.customerNumber)];
                const rowWasChangesRequested = rowFeedback?.state === "changes_needed";
                const baseline = submittedBaselineByRowId[row.id];
                const needsMeterReading = billingTypeNeedsMeterReading(row.billingType);
                const currentFixedAmount = row.fixedMonthlyAmount ?? 0;
                const isProposingFix =
                  row.billingType === "fixed-monthly" &&
                  (proposingFixRows[row.id] === true || row.proposedFixedMonthlyAmount !== undefined);
                const hasFixProposal =
                  row.billingType === "fixed-monthly" &&
                  row.proposedFixedMonthlyAmount !== undefined &&
                  Number.isFinite(row.proposedFixedMonthlyAmount) &&
                  (row.proposedFixedMonthlyAmount as number) > 0 &&
                  row.proposedFixedMonthlyAmount !== currentFixedAmount;
                // Only an *effective* proposal (a positive amount that differs from the
                // customer's current amount) counts as a change the manager can act on.
                const effectiveProposedAmount = hasFixProposal
                  ? (row.proposedFixedMonthlyAmount as number)
                  : null;
                const effectiveProposedNote = hasFixProposal ? (row.proposedFixedMonthlyNote ?? "") : "";
                const baselineProposedAmount = baseline?.proposedFixedMonthlyAmount ?? null;
                const baselineProposedNote =
                  baseline?.proposedFixedMonthlyAmount != null
                    ? (baseline.proposedFixedMonthlyNote ?? "")
                    : "";
                const rowHasModificationSinceSubmit = baseline
                  ? row.previousCounter !== baseline.previousCounter ||
                    row.newCounter !== baseline.newCounter ||
                    row.counterImageName !== baseline.counterImageName ||
                    row.billingType !== baseline.billingType ||
                    row.isMonitor !== baseline.isMonitor ||
                    row.obligatoryLinkedToCustomerNumber !== baseline.obligatoryLinkedToCustomerNumber ||
                    effectiveProposedAmount !== baselineProposedAmount ||
                    effectiveProposedNote !== baselineProposedNote ||
                    Boolean(counterImageDataByRowId[row.id])
                  : false;
                const rowIsApprovedByFix = rowWasChangesRequested && Boolean(validatedFixRows[row.id]);
                const rowIsApproved = rowFeedback?.state === "approved" || rowIsApprovedByFix;
                const rowNeedsChange = rowWasChangesRequested && !rowIsApprovedByFix;
                const rowLocked =
                  isChangesRequested && (rowFeedback?.state === "approved" || rowIsApprovedByFix);
                const rowReadOnly = rowLocked || !entryUnlockedForEdit;
                // For a free customer only the reading and its photo can be entered.
                const profileReadOnly = rowReadOnly || row.isFreeCustomer;
                const photoSend = photoSendByRowId[row.id];
                const unsentPhoto = counterImageDataByRowId[row.id];
                const consumption =
                  needsMeterReading && row.newCounter !== undefined && row.newCounter >= row.previousCounter
                    ? row.newCounter - row.previousCounter
                    : undefined;
                return (
                  <div
                    className={`card ${rowIsApproved ? "row-approved" : ""} ${rowNeedsChange ? "row-needs-change" : ""} ${row.isFreeCustomer ? "row-free" : ""}`}
                    key={row.id}
                  >
                    <strong>
                      {row.customerName || "New customer row"}{" "}
                      {row.customerNumber ? `(${row.customerNumber})` : ""}
                    </strong>
                    <p className="muted">
                      Region: {stationLabel(row.regionCode)}
                      {row.building ? ` | Building: ${row.building}` : ""}
                      {row.boxNumber ? ` | Box: ${row.boxNumber}` : ""} | Billing type: {row.billingType} |
                      Free: {row.isFreeCustomer ? "yes" : "no"} | Monitor: {row.isMonitor ? "yes" : "no"}
                      {row.billingType === "amp-only" || row.billingType === "both" ? (
                        <>
                          {" "}
                          | Subscribed ampere:{" "}
                          {row.subscribedAmpere ? (
                            `${row.subscribedAmpere}A`
                          ) : (
                            <strong style={{ color: "var(--danger)" }}>
                              not set — approval will fail until set on the customer profile
                            </strong>
                          )}
                        </>
                      ) : null}
                    </p>
                    <label>
                      Customer name:{" "}
                      <input
                        value={row.customerName}
                        disabled={profileReadOnly}
                        onChange={(e) => updateRow(row.id, { customerName: e.target.value })}
                      />
                    </label>
                    <br />
                    <label>
                      Customer number:{" "}
                      <input
                        value={row.customerNumber}
                        disabled={profileReadOnly}
                        onChange={(e) => updateRow(row.id, { customerNumber: e.target.value })}
                      />
                    </label>
                    <br />
                    {needsMeterReading && (
                      <>
                        <label>
                          Previous counter:{" "}
                          <input
                            type="number"
                            value={row.previousCounter}
                            disabled={profileReadOnly}
                            onChange={(e) =>
                              updateRow(row.id, {
                                previousCounter: Number(e.target.value || "0")
                              })
                            }
                          />
                        </label>
                        <br />
                      </>
                    )}
                    <label>
                      Billing type:{" "}
                      <select
                        value={row.billingType}
                        disabled={profileReadOnly}
                        onChange={(e) =>
                          updateRow(row.id, { billingType: e.target.value as BillingEntryRow["billingType"] })
                        }
                      >
                        <option value="both">both</option>
                        <option value="fixed-monthly">fixed-monthly</option>
                      </select>
                    </label>{" "}
                    <label>
                      <input type="checkbox" checked={row.isFreeCustomer} disabled /> Free customer
                    </label>
                    {!row.isFreeCustomer && (
                      <p className="muted" style={{ marginTop: 6, marginBottom: 0 }}>
                        Free status is manager-only — edit under Manager → Customers (customer profile).
                      </p>
                    )}{" "}
                    <label>
                      <input
                        type="checkbox"
                        checked={row.isMonitor}
                        disabled={profileReadOnly}
                        onChange={(e) =>
                          updateRow(row.id, {
                            isMonitor: e.target.checked,
                            obligatoryLinkedToCustomerNumber: e.target.checked
                              ? row.obligatoryLinkedToCustomerNumber
                              : undefined
                          })
                        }
                      />{" "}
                      Monitor customer
                    </label>
                    {row.isMonitor && (
                      <>
                        <br />
                        <label>
                          Linked obligatory customer:{" "}
                          <select
                            value={row.obligatoryLinkedToCustomerNumber ?? ""}
                            disabled={profileReadOnly}
                            onChange={(e) =>
                              updateRow(row.id, {
                                obligatoryLinkedToCustomerNumber: e.target.value || undefined
                              })
                            }
                          >
                            <option value="">Select obligatory customer</option>
                            {visibleRows
                              .filter(
                                (candidate) =>
                                  candidate.id !== row.id &&
                                  !candidate.isMonitor &&
                                  Boolean(candidate.customerNumber)
                              )
                              .map((candidate) => (
                                <option key={candidate.id} value={candidate.customerNumber}>
                                  {candidate.customerName || "Unnamed"} ({candidate.customerNumber})
                                </option>
                              ))}
                          </select>
                        </label>
                      </>
                    )}
                    <br />
                    {needsMeterReading ? (
                      <>
                        <label>
                          New counter:{" "}
                          <input
                            type="number"
                            value={row.newCounter ?? ""}
                            disabled={rowReadOnly}
                            onChange={(e) =>
                              updateRow(row.id, {
                                newCounter: e.target.value === "" ? undefined : Number(e.target.value)
                              })
                            }
                          />
                        </label>
                        <br />
                        <label>
                          {row.counterImageName
                            ? "Counter image (click preview, choose file to replace): "
                            : "Counter image (exactly 1): "}
                          <input
                            type="file"
                            accept="image/*"
                            disabled={rowReadOnly || isSubmitting}
                            onChange={(e) => handleImageChange(row.id, e.target.files?.[0])}
                          />
                        </label>
                        {photoSend?.status === "sending" ? (
                          <p className="muted" style={{ margin: "6px 0 0" }}>
                            Sending the photo...
                          </p>
                        ) : photoSend ? (
                          <p style={{ margin: "6px 0 0", color: "#b91c1c" }}>
                            {photoSend.status === "failed" ? "Photo not sent yet. " : ""}
                            {photoSend.message}{" "}
                            {photoSend.status === "failed" && unsentPhoto ? (
                              <button
                                type="button"
                                className="link-btn"
                                onClick={() => void sendRowPhoto(row.id, unsentPhoto)}
                              >
                                Send again
                              </button>
                            ) : null}
                          </p>
                        ) : parseMeterPhotoRef(row.counterImageName) ? (
                          <p className="muted" style={{ margin: "6px 0 0" }}>
                            Photo saved.
                          </p>
                        ) : null}
                        {getRowPreviewImage(row.id, row.counterImageName) ? (
                          <div style={{ marginTop: 8 }}>
                            <img
                              src={getRowPreviewImage(row.id, row.counterImageName)}
                              alt={`Counter ${row.customerNumber}`}
                              title="Click to preview"
                              loading="lazy"
                              decoding="async"
                              onClick={() =>
                                setImageModalSrc(getRowPreviewImage(row.id, row.counterImageName))
                              }
                              style={{
                                width: 140,
                                height: "auto",
                                borderRadius: 6,
                                border: "1px solid #d1d5db",
                                cursor: "pointer"
                              }}
                            />
                          </div>
                        ) : null}
                      </>
                    ) : row.billingType === "fixed-monthly" ? (
                      <div style={{ marginTop: 4 }}>
                        <p className="muted" style={{ margin: 0 }}>
                          Flat monthly charge — no counter reading or photo. The bill is the customer&apos;s
                          set monthly amount, the same every month.
                        </p>
                        <p style={{ margin: "6px 0 0" }}>
                          <strong>Fixed monthly amount:</strong>{" "}
                          {currentFixedAmount > 0
                            ? formatLbp(currentFixedAmount)
                            : "not set — a manager must set it on the customer profile"}
                        </p>
                        {!isProposingFix ? (
                          <button
                            type="button"
                            className="link-btn"
                            disabled={profileReadOnly}
                            onClick={() => {
                              setProposingFixRows((prev) => ({ ...prev, [row.id]: true }));
                              updateRow(row.id, {
                                proposedFixedMonthlyAmount:
                                  row.proposedFixedMonthlyAmount ?? (currentFixedAmount || undefined)
                              });
                            }}
                          >
                            Propose a different amount
                          </button>
                        ) : (
                          <div
                            style={{
                              marginTop: 8,
                              padding: 10,
                              borderRadius: 6,
                              border: "1px solid var(--changes-border)",
                              background: "var(--changes-muted)"
                            }}
                          >
                            <p className="muted" style={{ margin: "0 0 6px" }}>
                              Proposed correction — the manager approves or rejects this when validating the
                              batch. Nothing changes until then.
                            </p>
                            <label>
                              Proposed amount (LBP):{" "}
                              <input
                                type="number"
                                value={row.proposedFixedMonthlyAmount ?? ""}
                                disabled={profileReadOnly}
                                onChange={(e) =>
                                  updateRow(row.id, {
                                    proposedFixedMonthlyAmount:
                                      e.target.value === "" ? undefined : Number(e.target.value)
                                  })
                                }
                              />
                            </label>
                            <br />
                            <label>
                              Reason (optional):{" "}
                              <input
                                type="text"
                                value={row.proposedFixedMonthlyNote ?? ""}
                                disabled={profileReadOnly}
                                onChange={(e) =>
                                  updateRow(row.id, {
                                    proposedFixedMonthlyNote: e.target.value || undefined
                                  })
                                }
                              />
                            </label>
                            <br />
                            <button
                              type="button"
                              className="link-btn"
                              disabled={profileReadOnly}
                              onClick={() => {
                                setProposingFixRows((prev) => ({ ...prev, [row.id]: false }));
                                updateRow(row.id, {
                                  proposedFixedMonthlyAmount: undefined,
                                  proposedFixedMonthlyNote: undefined
                                });
                              }}
                            >
                              Remove proposal
                            </button>
                            {hasFixProposal && (
                              <p style={{ margin: "6px 0 0", color: "var(--warning)" }}>
                                Will send to manager: {formatLbp(currentFixedAmount)} →{" "}
                                {formatLbp(row.proposedFixedMonthlyAmount as number)}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="muted" style={{ marginTop: 4 }}>
                        Flat monthly charge ({row.billingType}) — no counter reading or photo needed.
                      </p>
                    )}
                    {row.isFreeCustomer && (
                      <p className="muted">
                        {needsMeterReading
                          ? "Free customer — the reading is optional and only follows the consumption. The bill is always 0."
                          : "Free customer — nothing to enter. The bill is always 0."}
                      </p>
                    )}
                    {rowFeedback?.note && (
                      <p style={{ color: rowNeedsChange ? "var(--danger)" : "var(--success)" }}>
                        Manager note: {rowFeedback.note}
                      </p>
                    )}
                    {consumption !== undefined && <p>Consumption (kWh): {consumption}</p>}
                    {submitAttempted && errors?.newCounter && (
                      <p style={{ color: "#b91c1c" }}>{errors.newCounter}</p>
                    )}
                    {submitAttempted && errors?.counterImageName && (
                      <p style={{ color: "#b91c1c" }}>{errors.counterImageName}</p>
                    )}
                    {submitAttempted && errors?.obligatoryLinkedToCustomerNumber && (
                      <p style={{ color: "#b91c1c" }}>{errors.obligatoryLinkedToCustomerNumber}</p>
                    )}
                    {submitAttempted && errors?.proposedFixedMonthlyAmount && (
                      <p style={{ color: "#b91c1c" }}>{errors.proposedFixedMonthlyAmount}</p>
                    )}
                    {rowNeedsChange && (
                      <div className="card-actions-right" style={{ marginTop: 10 }}>
                        <button
                          type="button"
                          className="warning-btn"
                          disabled={!rowHasModificationSinceSubmit}
                          onClick={() => setValidatedFixRows((prev) => ({ ...prev, [row.id]: true }))}
                          title={
                            rowHasModificationSinceSubmit
                              ? "Mark this corrected row as validated."
                              : "Modify this row first, then validate fix."
                          }
                        >
                          Validate Fix
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="card">
                {visibleRows.length > 0 && (
                  <>
                    <button onClick={saveDraftLocal} disabled={isSubmitting}>
                      Save Draft
                    </button>{" "}
                    <button onClick={submitForReview} disabled={isSubmitting}>
                      {isSubmitting ? "Submitting..." : "Submit For Review"}
                    </button>{" "}
                    {isFilteredByPlace && (
                      <p className="muted">
                        Submit For Review sends the whole station ({visibleRows.length} customers), not only
                        the {shownRows.length} shown.
                      </p>
                    )}
                  </>
                )}
                {banner && <p>{banner}</p>}
              </div>
            </>
          ) : (
            <div className="card">{banner && <p>{banner}</p>}</div>
          )}
          {imageModalSrc ? (
            <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Counter image preview">
              <div className="modal-card">
                <div className="row-between">
                  <h3 style={{ margin: 0 }}>Counter image</h3>
                  <button type="button" onClick={() => setImageModalSrc("")}>
                    X
                  </button>
                </div>
                <img
                  src={imageModalSrc}
                  alt="Counter full preview"
                  style={{ width: "100%", height: "auto" }}
                />
              </div>
            </div>
          ) : null}
        </>
      )}
    </AppShell>
  );
}

export default function BillingEntryPage() {
  return (
    <Suspense fallback={<div className="card">Loading entry...</div>}>
      <BillingEntryContent />
    </Suspense>
  );
}

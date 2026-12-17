import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CaptureTabResult,
  ClassroomStatus,
  FillClassroomPayload,
  FillResult,
  RuntimeEvent,
} from '../../core/types';
import {
  applyToClassroomWithFallback,
  captureActiveTabScreenshot,
  fetchClassroomFiles,
  getClassroomStatus,
  navigateClassroomUrl,
  subscribeClassroomUpdates,
} from '../chromeBridge';

describe('chromeBridge', () => {
  describe('getClassroomStatus', () => {
    it('requests GET_CLASSROOM_STATUS via runtime sender and returns status', async () => {
      const expected: ClassroomStatus = {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: false,
        detectedMaxScore: 10,
        studentKey: 'stu-01',
      };
      const sender = vi.fn().mockResolvedValue(expected);

      const status = await getClassroomStatus(sender);

      expect(sender).toHaveBeenCalledWith({ type: 'GET_CLASSROOM_STATUS' });
      expect(status).toEqual(expected);
    });

    it('falls back safely when runtime messaging throws', async () => {
      const sender = vi.fn().mockRejectedValue(new Error('Extension context invalidated'));

      const status = await getClassroomStatus(sender);

      expect(status).toEqual({
        onClassroom: false,
        canFillGrade: false,
        canFillComment: false,
        detectedMaxScore: null,
        studentKey: null,
      });
    });
  });

  describe('captureActiveTabScreenshot', () => {
    it('requests CAPTURE_ACTIVE_TAB via runtime sender and returns result', async () => {
      const expected: CaptureTabResult = {
        ok: true,
        dataUrl: 'data:image/png;base64,abc',
        mimeType: 'image/png',
      };
      const sender = vi.fn().mockResolvedValue(expected);

      const res = await captureActiveTabScreenshot(sender);

      expect(sender).toHaveBeenCalledWith({ type: 'CAPTURE_ACTIVE_TAB' });
      expect(res).toEqual(expected);
    });

    it('returns fallback Thai capture error when runtime sender throws', async () => {
      const sender = vi.fn().mockRejectedValue(new Error('Messaging failure'));

      const res = await captureActiveTabScreenshot(sender);

      expect(res).toEqual({
        ok: false,
        error: 'แท็บนี้แคปอัตโนมัติไม่ได้ ให้กด Win+Shift+S แล้ววางด้วย Ctrl+V แทน',
      });
    });
  });

  describe('applyToClassroomWithFallback', () => {
    const basePayload: FillClassroomPayload = {
      score: 8,
      commentText: '- ส่งงานไม่ครบ\n- ตัวแปรไม่ใช่ภาษาไทย',
      commentFillMode: 'append',
    };

    it('copies comment to clipboard and returns Thai partial-fill warning when gradeFilled=true and commentFilled=false', async () => {
      const fillResult: FillResult = {
        gradeFilled: true,
        commentFilled: false,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: 10,
        reason: 'ไม่พบช่อง Private Comment',
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        basePayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(runtimeSender).toHaveBeenCalledWith({ type: 'FILL_CLASSROOM', payload: basePayload });
      expect(clipboardWriter).toHaveBeenCalledWith(basePayload.commentText);
      expect(outcome).toEqual({
        result: fillResult,
        copiedToClipboard: true,
        notice: 'กรอกคะแนนแล้ว ไม่พบช่องคอมเมนต์ (คัดลอกแล้ว Ctrl+V)',
        tone: 'warning',
      });
    });

    it('handles clipboard failure gracefully on partial fill', async () => {
      const fillResult: FillResult = {
        gradeFilled: true,
        commentFilled: false,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: 10,
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockRejectedValue(new Error('NotAllowedError'));

      const outcome = await applyToClassroomWithFallback(
        basePayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(outcome.copiedToClipboard).toBe(false);
      expect(outcome.tone).toBe('warning');
      expect(outcome.notice).toContain('กรอกคะแนนแล้ว');
      expect(outcome.notice).toContain('คอมเมนต์');
    });

    it('returns tone: success without touching clipboard when both grade and comment succeed', async () => {
      const fillResult: FillResult = {
        gradeFilled: true,
        commentFilled: true,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: 10,
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        basePayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(clipboardWriter).not.toHaveBeenCalled();
      expect(outcome.copiedToClipboard).toBe(false);
      expect(outcome.tone).toBe('success');
      expect(outcome.notice).toBe('กรอกคะแนน + คอมเมนต์แล้ว (อย่าลืมโพสต์/ส่งคืน)');
    });

    it('returns tone: success when one field succeeds and the other is skipped', async () => {
      const fillResult: FillResult = {
        gradeFilled: true,
        commentFilled: false,
        gradeSkipped: false,
        commentSkipped: true,
        detectedMaxScore: 10,
      };
      const payloadOnlyScore: FillClassroomPayload = {
        score: 9,
        commentText: '',
        commentFillMode: 'append',
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        payloadOnlyScore,
        clipboardWriter,
        runtimeSender,
      );

      expect(clipboardWriter).not.toHaveBeenCalled();
      expect(outcome.copiedToClipboard).toBe(false);
      expect(outcome.tone).toBe('success');
      expect(outcome.notice).toBe('กรอกคะแนนแล้ว (อย่าลืมส่งคืน)');
    });

    it('copies comment and returns Thai refresh hint when needsRefresh=true', async () => {
      const fillResult: FillResult = {
        gradeFilled: false,
        commentFilled: false,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: null,
        needsRefresh: true,
        reason: 'needs_refresh',
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        basePayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(clipboardWriter).toHaveBeenCalledWith(basePayload.commentText);
      expect(outcome.copiedToClipboard).toBe(true);
      expect(outcome.tone).toBe('warning');
      expect(outcome.notice).toContain('รีเฟรชหน้า Classroom 1 ครั้ง');
    });

    it('copies comment and warns clearly when not on Google Classroom', async () => {
      const fillResult: FillResult = {
        gradeFilled: false,
        commentFilled: false,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: null,
        reason: 'not_on_classroom',
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        basePayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(clipboardWriter).toHaveBeenCalledWith(basePayload.commentText);
      expect(outcome.copiedToClipboard).toBe(true);
      expect(outcome.tone).toBe('warning');
      expect(outcome.notice).toContain('ไม่ได้อยู่หน้า Classroom');
    });

    it('warns when Private Comment filled but Grade input was not found', async () => {
      const fillResult: FillResult = {
        gradeFilled: false,
        commentFilled: true,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: null,
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        basePayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(clipboardWriter).not.toHaveBeenCalled();
      expect(outcome.copiedToClipboard).toBe(false);
      expect(outcome.tone).toBe('warning');
      expect(outcome.notice).toContain('คอมเมนต์');
      expect(outcome.notice).toContain('คะแนน');
    });

    it('copies comment and warns when neither field is found on Classroom page', async () => {
      const fillResult: FillResult = {
        gradeFilled: false,
        commentFilled: false,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: null,
        reason: 'ไม่พบช่องกรอกคะแนนและช่อง Private Comment บนหน้านี้',
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        basePayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(clipboardWriter).toHaveBeenCalledWith(basePayload.commentText);
      expect(outcome.copiedToClipboard).toBe(true);
      expect(outcome.tone).toBe('warning');
    });

    it('copies comment and returns tone: error when runtimeSender throws', async () => {
      const runtimeSender = vi.fn().mockRejectedValue(new Error('Service worker unavailable'));
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        basePayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(clipboardWriter).toHaveBeenCalledWith(basePayload.commentText);
      expect(outcome.copiedToClipboard).toBe(true);
      expect(outcome.tone).toBe('error');
      expect(outcome.result.reason).toBe('runtime_error');
    });

    it('warns without calling clipboard when both score and comment are skipped', async () => {
      const emptyPayload: FillClassroomPayload = {
        score: null,
        commentText: '   ',
        commentFillMode: 'append',
      };
      const fillResult: FillResult = {
        gradeFilled: false,
        commentFilled: false,
        gradeSkipped: true,
        commentSkipped: true,
        detectedMaxScore: 10,
      };
      const runtimeSender = vi.fn().mockResolvedValue(fillResult);
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const outcome = await applyToClassroomWithFallback(
        emptyPayload,
        clipboardWriter,
        runtimeSender,
      );

      expect(clipboardWriter).not.toHaveBeenCalled();
      expect(outcome.copiedToClipboard).toBe(false);
      expect(outcome.tone).toBe('warning');
    });
  });

  describe('default chrome.runtime wiring', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('uses global chrome.runtime when optional arguments are omitted', async () => {
      const status: ClassroomStatus = {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 10,
        studentKey: 'stu-99',
      };
      const sendMessage = vi.fn().mockResolvedValue(status);
      const addListener = vi.fn();
      const removeListener = vi.fn();

      vi.stubGlobal('chrome', {
        runtime: {
          sendMessage,
          onMessage: { addListener, removeListener },
        },
      });

      const fetched = await getClassroomStatus();
      expect(sendMessage).toHaveBeenCalledWith({ type: 'GET_CLASSROOM_STATUS' });
      expect(fetched).toEqual(status);

      const unsubscribe = subscribeClassroomUpdates(vi.fn());
      expect(addListener).toHaveBeenCalledTimes(1);
      unsubscribe();
      expect(removeListener).toHaveBeenCalledTimes(1);
    });
  });

  describe('subscribeClassroomUpdates', () => {
    it('forwards CLASSROOM_STATE_UPDATED messages and unsubscribes cleanly', () => {
      let registered:
        | ((message: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => void)
        | undefined;
      const addListener = vi.fn((fn) => {
        registered = fn;
      });
      const removeListener = vi.fn();
      const handler = vi.fn();

      const unsubscribe = subscribeClassroomUpdates(handler, {
        addListener,
        removeListener,
      });

      expect(addListener).toHaveBeenCalledTimes(1);

      const event: RuntimeEvent = {
        type: 'CLASSROOM_STATE_UPDATED',
        status: {
          onClassroom: true,
          canFillGrade: true,
          canFillComment: true,
          detectedMaxScore: 100,
          studentKey: 'stu-2',
        },
      };
      registered!(event, {}, vi.fn());
      registered!({ type: 'OTHER_EVENT' }, {}, vi.fn());

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(event.status);

      unsubscribe();
      expect(removeListener).toHaveBeenCalledWith(registered);
    });

    it('ignores background tabs (sender.tab.active === false) and accepts active tab or service worker pushes', async () => {
      let registered:
        | ((message: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => void)
        | undefined;
      const handler = vi.fn();

      const unsubscribe = subscribeClassroomUpdates(handler, {
        addListener: (fn) => {
          registered = fn;
        },
        removeListener: vi.fn(),
      });

      const bgStatus: ClassroomStatus = {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 50,
        studentKey: 'stu-bg',
      };
      const activeStatus: ClassroomStatus = {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 20,
        studentKey: 'stu-active',
      };
      const workerPushStatus: ClassroomStatus = {
        onClassroom: false,
        canFillGrade: false,
        canFillComment: false,
        detectedMaxScore: null,
        studentKey: null,
      };

      // Background tab in same window -> rejected
      registered!({ type: 'CLASSROOM_STATE_UPDATED', status: bgStatus }, { tab: { id: 9, active: false } }, vi.fn());
      expect(handler).not.toHaveBeenCalled();

      // Active tab content script -> accepted
      registered!({ type: 'CLASSROOM_STATE_UPDATED', status: activeStatus }, { tab: { id: 10, active: true } }, vi.fn());
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenLastCalledWith(activeStatus);

      // Service worker push (no sender.tab / undefined sender) -> accepted
      registered!({ type: 'CLASSROOM_STATE_UPDATED', status: workerPushStatus }, undefined, vi.fn());
      expect(handler).toHaveBeenCalledTimes(2);
      expect(handler).toHaveBeenLastCalledWith(workerPushStatus);

      // Background window tab when chrome.windows.getLastFocused reports another window -> rejected
      vi.stubGlobal('chrome', {
        windows: {
          getLastFocused: vi.fn().mockResolvedValue({ id: 1 }),
        },
      });
      registered!(
        { type: 'CLASSROOM_STATE_UPDATED', status: bgStatus },
        { tab: { id: 11, active: true, windowId: 2 } },
        vi.fn(),
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(handler).toHaveBeenCalledTimes(2);

      // Active tab in last-focused window -> accepted
      registered!(
        { type: 'CLASSROOM_STATE_UPDATED', status: activeStatus },
        { tab: { id: 12, active: true, windowId: 1 } },
        vi.fn(),
      );
      await vi.waitFor(() => {
        expect(handler).toHaveBeenCalledTimes(3);
      });
      expect(handler).toHaveBeenLastCalledWith(activeStatus);

      vi.unstubAllGlobals();
      unsubscribe();
    });
  });

  describe('autoPostComment outcome summaries', () => {
    it('reports posted success when autoPostComment succeeds and reminds user to press Return manually', async () => {
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);
      const runtimeSender = vi.fn().mockResolvedValue({
        gradeFilled: true,
        commentFilled: true,
        commentPosted: true,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: 5,
      });

      const outcome = await applyToClassroomWithFallback(
        {
          score: 3,
          commentText: 'ยังไม่มี else',
          commentFillMode: 'append',
          autoPostComment: true,
        },
        clipboardWriter,
        runtimeSender,
      );

      expect(outcome.tone).toBe('success');
      expect(outcome.copiedToClipboard).toBe(false);
      expect(outcome.notice).toContain('โพสต์');
      expect(outcome.notice).toMatch(/Return|ส่งคืน/);
    });

    it('reports warning when comment filled but Post button could not be clicked automatically', async () => {
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);
      const runtimeSender = vi.fn().mockResolvedValue({
        gradeFilled: true,
        commentFilled: true,
        commentPosted: false,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: 5,
      });

      const outcome = await applyToClassroomWithFallback(
        {
          score: 3,
          commentText: 'ยังไม่มี else',
          commentFillMode: 'append',
          autoPostComment: true,
        },
        clipboardWriter,
        runtimeSender,
      );

      expect(outcome.tone).toBe('warning');
      expect(outcome.notice).toContain('Post');
    });

    it('reports concise notices for autoNextStudent success, missing next button, and unposted comment guard', async () => {
      const clipboardWriter = vi.fn().mockResolvedValue(undefined);

      const nextPosted = await applyToClassroomWithFallback(
        {
          score: 4,
          commentText: 'ยังไม่ใช้ for',
          commentFillMode: 'append',
          autoPostComment: true,
          autoNextStudent: true,
        },
        clipboardWriter,
        vi.fn().mockResolvedValue({
          gradeFilled: true,
          commentFilled: true,
          commentPosted: true,
          movedToNextStudent: true,
          gradeSkipped: false,
          commentSkipped: false,
          detectedMaxScore: 5,
        }),
      );
      expect(nextPosted.tone).toBe('success');
      expect(nextPosted.notice).toBe('กรอก + โพสต์แล้ว • ไปคนถัดไป');

      const nextScoreOnly = await applyToClassroomWithFallback(
        {
          score: 5,
          commentText: '',
          commentFillMode: 'append',
          autoPostComment: false,
          autoNextStudent: true,
        },
        clipboardWriter,
        vi.fn().mockResolvedValue({
          gradeFilled: true,
          commentFilled: false,
          movedToNextStudent: true,
          gradeSkipped: false,
          commentSkipped: true,
          detectedMaxScore: 5,
        }),
      );
      expect(nextScoreOnly.tone).toBe('success');
      expect(nextScoreOnly.notice).toBe('กรอกคะแนนแล้ว • ไปคนถัดไป');

      const noNextBtn = await applyToClassroomWithFallback(
        {
          score: 5,
          commentText: '',
          commentFillMode: 'append',
          autoPostComment: false,
          autoNextStudent: true,
        },
        clipboardWriter,
        vi.fn().mockResolvedValue({
          gradeFilled: true,
          commentFilled: false,
          movedToNextStudent: false,
          gradeSkipped: false,
          commentSkipped: true,
          detectedMaxScore: 5,
        }),
      );
      expect(noNextBtn.tone).toBe('success');
      expect(noNextBtn.notice).toBe('กรอกคะแนนแล้ว (ไม่พบคนถัดไป)');

      const unpostedGuard = await applyToClassroomWithFallback(
        {
          score: 4,
          commentText: 'ยังไม่ใช้ for',
          commentFillMode: 'append',
          autoPostComment: false,
          autoNextStudent: true,
        },
        clipboardWriter,
        vi.fn().mockResolvedValue({
          gradeFilled: true,
          commentFilled: true,
          movedToNextStudent: false,
          gradeSkipped: false,
          commentSkipped: false,
          detectedMaxScore: 5,
        }),
      );
      expect(unpostedGuard.tone).toBe('warning');
      expect(unpostedGuard.notice).toBe('กรอกแล้ว ยังไม่โพสต์ (ไม่ข้ามคนถัดไป)');
    });
  });

  describe('fetchClassroomFiles', () => {
    it('forwards FETCH_CLASSROOM_FILES and returns fallback error on rejection', async () => {
      const okPayload = {
        ok: true as const,
        source: 'drive' as const,
        attachments: [
          {
            id: 'att-1',
            name: 'code.png',
            kind: 'image' as const,
            mimeType: 'image/png',
            sizeBytes: 12,
            base64Data: 'AAAA',
          },
        ],
      };
      const sender = vi.fn().mockResolvedValue(okPayload);
      expect(await fetchClassroomFiles(sender)).toEqual(okPayload);
      expect(sender).toHaveBeenCalledWith({ type: 'FETCH_CLASSROOM_FILES' });

      const failed = await fetchClassroomFiles(vi.fn().mockRejectedValue(new Error('offline')));
      expect(failed.ok).toBe(false);
    });
  });

  describe('navigateClassroomUrl', () => {
    it('forwards NAVIGATE_CLASSROOM_URL and returns boolean ok status', async () => {
      const url = 'https://classroom.google.com/u/0/g/tg/C1/A2/stu1';
      const sender = vi.fn().mockResolvedValue({ ok: true });
      expect(await navigateClassroomUrl(url, sender)).toBe(true);
      expect(sender).toHaveBeenCalledWith({ type: 'NAVIGATE_CLASSROOM_URL', url });

      expect(await navigateClassroomUrl(url, vi.fn().mockResolvedValue({ ok: false }))).toBe(false);
      expect(await navigateClassroomUrl(url, vi.fn().mockRejectedValue(new Error('err')))).toBe(false);
    });
  });
});

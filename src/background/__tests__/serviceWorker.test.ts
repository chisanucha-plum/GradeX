import { describe, expect, it, vi } from 'vitest';
import type { ClassroomStatus, FillClassroomPayload, FillResult } from '../../core/types';
import {
  handleRuntimeRequest,
  registerBackgroundListeners,
  type ChromeLike,
} from '../serviceWorker';

function createMockChrome(overrides: Partial<ChromeLike> = {}): ChromeLike {
  return {
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      sendMessage: vi.fn(),
      captureVisibleTab: vi.fn(),
    },
    sidePanel: {
      setPanelBehavior: vi.fn().mockResolvedValue(undefined),
    },
    runtime: {
      onMessage: {
        addListener: vi.fn(),
      },
    },
    ...overrides,
  };
}

describe('serviceWorker handleRuntimeRequest', () => {
  describe('GET_CLASSROOM_STATUS', () => {
    it('returns onClassroom: false on non-Classroom URL without throwing or messaging tab', async () => {
      const mockChrome = createMockChrome({
        tabs: {
          query: vi.fn().mockResolvedValue([{ id: 10, url: 'https://example.com/page', windowId: 1 }]),
          sendMessage: vi.fn(),
          captureVisibleTab: vi.fn(),
        },
      });

      const result = await handleRuntimeRequest({ type: 'GET_CLASSROOM_STATUS' }, mockChrome);

      expect(result).toEqual({
        onClassroom: false,
        canFillGrade: false,
        canFillComment: false,
        detectedMaxScore: null,
        studentKey: null,
      });
      expect(mockChrome.tabs?.sendMessage).not.toHaveBeenCalled();
    });

    it('rejects lookalike hostnames like classroom.google.com.evil.com', async () => {
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 11, url: 'https://classroom.google.com.evil.com/', windowId: 1 }]),
          sendMessage: vi.fn(),
          captureVisibleTab: vi.fn(),
        },
      });

      const result = await handleRuntimeRequest({ type: 'GET_CLASSROOM_STATUS' }, mockChrome);

      expect(result).toEqual({
        onClassroom: false,
        canFillGrade: false,
        canFillComment: false,
        detectedMaxScore: null,
        studentKey: null,
      });
      expect(mockChrome.tabs?.sendMessage).not.toHaveBeenCalled();
    });

    it('returns onClassroom: false when no active tab is found', async () => {
      const mockChrome = createMockChrome({
        tabs: {
          query: vi.fn().mockResolvedValue([]),
          sendMessage: vi.fn(),
          captureVisibleTab: vi.fn(),
        },
      });

      const result = await handleRuntimeRequest({ type: 'GET_CLASSROOM_STATUS' }, mockChrome);

      expect(result).toEqual({
        onClassroom: false,
        canFillGrade: false,
        canFillComment: false,
        detectedMaxScore: null,
        studentKey: null,
      });
    });

    it('forwards PING_STATUS to active Classroom tab and returns content script status', async () => {
      const status: ClassroomStatus = {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 10,
        studentKey: 'stu-1',
      };
      const sendMessage = vi.fn().mockResolvedValue(status);
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([
              { id: 42, url: 'https://classroom.google.com/c/123/a/456/submissions', windowId: 2 },
            ]),
          sendMessage,
          captureVisibleTab: vi.fn(),
        },
      });

      const result = await handleRuntimeRequest({ type: 'GET_CLASSROOM_STATUS' }, mockChrome);

      expect(sendMessage).toHaveBeenCalledWith(42, { type: 'PING_STATUS' });
      expect(result).toEqual(status);
    });

    it('returns needsRefresh: true when Classroom content script is not loaded yet', async () => {
      const sendMessage = vi
        .fn()
        .mockRejectedValue(new Error('Could not establish connection. Receiving end does not exist.'));
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 42, url: 'https://classroom.google.com/u/0/h', windowId: 2 }]),
          sendMessage,
          captureVisibleTab: vi.fn(),
        },
      });

      const result = await handleRuntimeRequest({ type: 'GET_CLASSROOM_STATUS' }, mockChrome);

      expect(result).toEqual({
        onClassroom: true,
        canFillGrade: false,
        canFillComment: false,
        detectedMaxScore: null,
        studentKey: null,
        needsRefresh: true,
      });
    });
  });

  describe('CAPTURE_ACTIVE_TAB', () => {
    it('captures PNG when decoded base64 size is <= 2 MB', async () => {
      const smallBase64 = 'A'.repeat(1024);
      const pngDataUrl = `data:image/png;base64,${smallBase64}`;
      const captureVisibleTab = vi.fn().mockResolvedValue(pngDataUrl);
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 5, url: 'https://classroom.google.com/', windowId: 99 }]),
          sendMessage: vi.fn(),
          captureVisibleTab,
        },
      });

      const result = await handleRuntimeRequest({ type: 'CAPTURE_ACTIVE_TAB' }, mockChrome);

      expect(captureVisibleTab).toHaveBeenCalledTimes(1);
      expect(captureVisibleTab).toHaveBeenCalledWith(99, { format: 'png' });
      expect(result).toEqual({
        ok: true,
        dataUrl: pngDataUrl,
        mimeType: 'image/png',
      });
    });

    it('keeps PNG when decoded base64 size is exactly 2 MB (2,097,152 bytes)', async () => {
      // 2,796,200 chars + 'AA==' (4 chars) = 2,796,204 chars -> (2,796,204 * 3 / 4) - 2 = 2,097,151 bytes;
      // 2,796,204 chars without padding = 2,097,153 bytes;
      // 2,796,200 chars + 'AAA=' (4 chars) = 2,796,204 chars -> (2,796,204 * 3 / 4) - 1 = 2,097,152 bytes (exact 2 MB).
      const exact2MbBase64 = `${'A'.repeat(2_796_200)}AAA=`;
      const pngDataUrl = `data:image/png;base64,${exact2MbBase64}`;
      const captureVisibleTab = vi.fn().mockResolvedValue(pngDataUrl);
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 5, url: 'https://classroom.google.com/', windowId: 10 }]),
          sendMessage: vi.fn(),
          captureVisibleTab,
        },
      });

      const result = await handleRuntimeRequest({ type: 'CAPTURE_ACTIVE_TAB' }, mockChrome);

      expect(captureVisibleTab).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        ok: true,
        dataUrl: pngDataUrl,
        mimeType: 'image/png',
      });
    });

    it('re-captures as JPEG quality 85 when PNG decoded size exceeds 2 MB', async () => {
      // 2 * 1024 * 1024 bytes = 2,097,152 bytes -> base64 length > 2,796,203 chars
      const largeBase64 = 'A'.repeat(2_900_000);
      const largePngDataUrl = `data:image/png;base64,${largeBase64}`;
      const jpegDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
      const captureVisibleTab = vi
        .fn()
        .mockResolvedValueOnce(largePngDataUrl)
        .mockResolvedValueOnce(jpegDataUrl);

      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 5, url: 'https://drive.google.com/file/d/1', windowId: 77 }]),
          sendMessage: vi.fn(),
          captureVisibleTab,
        },
      });

      const result = await handleRuntimeRequest({ type: 'CAPTURE_ACTIVE_TAB' }, mockChrome);

      expect(captureVisibleTab).toHaveBeenCalledTimes(2);
      expect(captureVisibleTab).toHaveBeenNthCalledWith(1, 77, { format: 'png' });
      expect(captureVisibleTab).toHaveBeenNthCalledWith(2, 77, { format: 'jpeg', quality: 85 });
      expect(result).toEqual({
        ok: true,
        dataUrl: jpegDataUrl,
        mimeType: 'image/jpeg',
      });
    });

    it('returns clear Thai guidance when captureVisibleTab throws a host permission error', async () => {
      const captureVisibleTab = vi
        .fn()
        .mockRejectedValue(new Error('Either the <all_urls> or activeTab permission is required.'));
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 8, url: 'https://example.com/', windowId: 3 }]),
          sendMessage: vi.fn(),
          captureVisibleTab,
        },
      });

      const result = await handleRuntimeRequest({ type: 'CAPTURE_ACTIVE_TAB' }, mockChrome);

      expect(result).toEqual({
        ok: false,
        error: 'แท็บนี้แคปอัตโนมัติไม่ได้ — ใช้ Win+Shift+S แล้วกด Ctrl+V วางภาพที่นี่แทนได้ครับ',
      });
    });
  });

  describe('FILL_CLASSROOM', () => {
    const payload: FillClassroomPayload = {
      score: 8,
      commentText: 'ส่งงานไม่ครบ',
      commentFillMode: 'append',
    };

    it('returns not_on_classroom when active tab is not Google Classroom', async () => {
      const sendMessage = vi.fn();
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 3, url: 'https://docs.google.com/document/1', windowId: 1 }]),
          sendMessage,
          captureVisibleTab: vi.fn(),
        },
      });

      const result = await handleRuntimeRequest({ type: 'FILL_CLASSROOM', payload }, mockChrome);

      expect(sendMessage).not.toHaveBeenCalled();
      expect(result).toEqual({
        gradeFilled: false,
        commentFilled: false,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: null,
        reason: 'not_on_classroom',
      });
    });

    it('forwards payload to active Classroom tab and returns FillResult', async () => {
      const fillResult: FillResult = {
        gradeFilled: true,
        commentFilled: true,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: 10,
      };
      const sendMessage = vi.fn().mockResolvedValue(fillResult);
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 12, url: 'https://classroom.google.com/c/1/a/2', windowId: 1 }]),
          sendMessage,
          captureVisibleTab: vi.fn(),
        },
      });

      const result = await handleRuntimeRequest({ type: 'FILL_CLASSROOM', payload }, mockChrome);

      expect(sendMessage).toHaveBeenCalledWith(12, { type: 'FILL_CLASSROOM', payload });
      expect(result).toEqual(fillResult);
    });

    it('returns needsRefresh: true when content script connection fails during FILL_CLASSROOM', async () => {
      const sendMessage = vi
        .fn()
        .mockRejectedValue(new Error('Could not establish connection. Receiving end does not exist.'));
      const mockChrome = createMockChrome({
        tabs: {
          query: vi
            .fn()
            .mockResolvedValue([{ id: 12, url: 'https://classroom.google.com/c/1/a/2', windowId: 1 }]),
          sendMessage,
          captureVisibleTab: vi.fn(),
        },
      });

      const result = await handleRuntimeRequest(
        {
          type: 'FILL_CLASSROOM',
          payload: { score: null, commentText: '  ', commentFillMode: 'replace' },
        },
        mockChrome,
      );

      expect(result).toEqual({
        gradeFilled: false,
        commentFilled: false,
        gradeSkipped: true,
        commentSkipped: true,
        detectedMaxScore: null,
        needsRefresh: true,
        reason: 'needs_refresh',
      });
    });
  });

  describe('registerBackgroundListeners', () => {
    it('configures sidePanel behavior (swallowing rejection) and registers async runtime message handler', async () => {
      const setPanelBehavior = vi.fn().mockRejectedValue(new Error('not supported'));
      let capturedListener:
        | ((
            message: unknown,
            sender: unknown,
            sendResponse: (response: unknown) => void,
          ) => boolean | void)
        | undefined;
      const addListener = vi.fn((listener) => {
        capturedListener = listener;
      });

      const mockChrome = createMockChrome({
        sidePanel: { setPanelBehavior },
        runtime: { onMessage: { addListener } },
        tabs: {
          query: vi.fn().mockResolvedValue([{ id: 1, url: 'https://example.com', windowId: 1 }]),
          sendMessage: vi.fn(),
          captureVisibleTab: vi.fn(),
        },
      });

      expect(() => registerBackgroundListeners(mockChrome)).not.toThrow();
      expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
      expect(addListener).toHaveBeenCalledTimes(1);
      expect(capturedListener).toBeDefined();

      // Ignores content script broadcast events without keeping channel open
      const sendResponse = vi.fn();
      const keepOpenForEvent = capturedListener!(
        {
          type: 'CLASSROOM_STATE_UPDATED',
          status: {
            onClassroom: true,
            canFillGrade: false,
            canFillComment: false,
            detectedMaxScore: null,
            studentKey: null,
          },
        },
        {},
        sendResponse,
      );
      expect(keepOpenForEvent).toBe(false);
      expect(sendResponse).not.toHaveBeenCalled();

      // Handles RuntimeRequest asynchronously and returns true
      const keepOpenForRequest = capturedListener!(
        { type: 'GET_CLASSROOM_STATUS' },
        {},
        sendResponse,
      );
      expect(keepOpenForRequest).toBe(true);
      await vi.waitFor(() => {
        expect(sendResponse).toHaveBeenCalledWith({
          onClassroom: false,
          canFillGrade: false,
          canFillComment: false,
          detectedMaxScore: null,
          studentKey: null,
        });
      });
    });
  });
});

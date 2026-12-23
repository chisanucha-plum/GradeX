import { describe, expect, it, vi } from 'vitest';
import type {
  ClassroomFileRef,
  ClassroomStatus,
  FetchClassroomFilesResult,
  FillClassroomPayload,
  FillResult,
} from '../../core/types';
import {
  handleRuntimeRequest,
  pushActiveTabStatus,
  registerBackgroundListeners,
  type ChromeLike,
  type ChromeTabLike,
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
        error: 'แท็บนี้แคปอัตโนมัติไม่ได้ ให้กด Win+Shift+S แล้ววางด้วย Ctrl+V แทน',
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

  describe('FETCH_CLASSROOM_FILES', () => {
    it('downloads Drive images and Google Docs from extracted refs with credentials: include and UTF-8 Content-Disposition names', async () => {
      const refs: ClassroomFileRef[] = [
        { driveId: '1CodeShotDriveIdABCDEFG11', kind: 'drive', name: 'code (De...', authuser: '1' },
        { driveId: '1DocReportDriveIdABCDEF22', kind: 'gdoc', name: 'report', authuser: '1' },
      ];
      const sendMessage = vi.fn().mockResolvedValue(refs);
      const mockChrome = createMockChrome({
        tabs: {
          query: vi.fn().mockResolvedValue([
            {
              id: 21,
              url: 'https://classroom.google.com/u/1/g/tg/C1/A2/s1',
              windowId: 5,
            },
          ]),
          sendMessage,
          captureVisibleTab: vi.fn(),
        },
      });

      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        expect(init?.credentials).toBe('include');
        if (url.includes('1CodeShotDriveIdABCDEFG11')) {
          return new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: {
              'Content-Type': 'image/png',
              'Content-Disposition':
                "attachment; filename*=UTF-8''%E0%B8%87%E0%B8%B2%E0%B8%99.png",
            },
          });
        }
        if (url.includes('docs.google.com/document/d/1DocReportDriveIdABCDEF22/export?format=txt')) {
          return new Response('x = 1\nprint(x)', {
            status: 200,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
        return new Response('Not found', { status: 404 });
      });

      const result = (await handleRuntimeRequest(
        { type: 'FETCH_CLASSROOM_FILES' },
        mockChrome,
        fetchMock as unknown as typeof fetch,
      )) as FetchClassroomFilesResult;

      expect(sendMessage).toHaveBeenCalledWith(21, { type: 'EXTRACT_CLASSROOM_FILES' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.source).toBe('drive');
        expect(result.attachments).toHaveLength(2);
        expect(result.attachments[0]).toMatchObject({
          name: 'งาน.png',
          kind: 'image',
          mimeType: 'image/png',
          base64Data: 'iVBORw==',
        });
        expect(result.attachments[1]).toMatchObject({
          name: 'report.txt',
          kind: 'text',
          textContent: 'x = 1\nprint(x)',
        });
      }
      expect(mockChrome.tabs?.captureVisibleTab).not.toHaveBeenCalled();
    });

    it('fetches known image refs directly via lh3=w1280, falls back to lh3 when Drive returns HTML interstitial, and falls back to captureVisibleTab when all fail', async () => {
      const imageRef: ClassroomFileRef[] = [
        { driveId: '1DirectImageDriveIdABC11', kind: 'drive', name: 'shot.png' },
      ];
      const unknownRef: ClassroomFileRef[] = [
        { driveId: '1BlockedDriveIdABCDEFG33', kind: 'drive', name: 'submission_chunk' },
      ];
      const makeChromeFor = (refs: ClassroomFileRef[]) =>
        createMockChrome({
          tabs: {
            query: vi.fn().mockResolvedValue([
              { id: 22, url: 'https://classroom.google.com/c/1/a/2/submissions/s1', windowId: 6 },
            ]),
            sendMessage: vi.fn().mockResolvedValue(refs),
            captureVisibleTab: vi.fn().mockResolvedValue('data:image/png;base64,iVBORw0KGgo='),
          },
        });

      // 1. Known image extension hits lh3=w1280 directly in 1 round-trip without hitting drive.google.com/uc
      const directLh3Fetch = vi.fn(async (url: string) => {
        if (url.includes('lh3.googleusercontent.com/d/1DirectImageDriveIdABC11=w1280')) {
          return new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          });
        }
        return new Response('Unexpected URL', { status: 500 });
      });
      const viaDirect = (await handleRuntimeRequest(
        { type: 'FETCH_CLASSROOM_FILES' },
        makeChromeFor(imageRef),
        directLh3Fetch as unknown as typeof fetch,
      )) as FetchClassroomFilesResult;
      expect(directLh3Fetch).toHaveBeenCalledTimes(1);
      expect(viaDirect.ok).toBe(true);
      if (viaDirect.ok) {
        expect(viaDirect.source).toBe('drive');
        expect(viaDirect.attachments[0]).toMatchObject({ kind: 'image', mimeType: 'image/png' });
      }

      // 2. Non-image ref where primary Drive returns HTML login/interstitial falls back to lh3=w1280
      const lh3Fetch = vi.fn(async (url: string) => {
        if (url.includes('drive.google.com/uc')) {
          return new Response('<html>Sign in</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (url.includes('lh3.googleusercontent.com/d/1BlockedDriveIdABCDEFG33=w1280')) {
          return new Response(new Uint8Array([255, 216, 255, 224]), {
            status: 200,
            headers: { 'Content-Type': 'image/jpeg' },
          });
        }
        return new Response('Nope', { status: 403 });
      });

      const mockChrome = makeChromeFor(unknownRef);
      const viaLh3 = (await handleRuntimeRequest(
        { type: 'FETCH_CLASSROOM_FILES' },
        mockChrome,
        lh3Fetch as unknown as typeof fetch,
      )) as FetchClassroomFilesResult;
      expect(viaLh3.ok).toBe(true);
      if (viaLh3.ok) {
        expect(viaLh3.source).toBe('drive');
        expect(viaLh3.attachments[0]).toMatchObject({
          kind: 'image',
          mimeType: 'image/jpeg',
        });
      }

      // 3. Both Drive and lh3 fail -> falls back to captureVisibleTab (source: 'capture')
      const failingFetch = vi.fn().mockResolvedValue(new Response('Forbidden', { status: 403 }));
      const viaCapture = (await handleRuntimeRequest(
        { type: 'FETCH_CLASSROOM_FILES' },
        mockChrome,
        failingFetch as unknown as typeof fetch,
      )) as FetchClassroomFilesResult;
      expect(viaCapture.ok).toBe(true);
      if (viaCapture.ok) {
        expect(viaCapture.source).toBe('capture');
        expect(viaCapture.attachments).toHaveLength(1);
        expect(viaCapture.attachments[0]).toMatchObject({
          kind: 'image',
          mimeType: 'image/png',
          base64Data: 'iVBORw0KGgo=',
        });
      }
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

    it('pushes CLASSROOM_STATE_UPDATED on tabs.onActivated, active tabs.onUpdated, and windows.onFocusChanged while ignoring inactive/non-actionable events', async () => {
      let onActivatedCb: ((info: { tabId: number; windowId: number }) => void) | undefined;
      let onUpdatedCb:
        | ((tabId: number, changeInfo: { status?: string; url?: string }, tab: ChromeTabLike) => void)
        | undefined;
      let onFocusChangedCb: ((windowId: number) => void) | undefined;

      const activeStatus: ClassroomStatus = {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 20,
        studentKey: 'stu-live',
      };

      const tabsQuery = vi
        .fn()
        .mockResolvedValue([
          { id: 7, url: 'https://classroom.google.com/c/1/a/2/submissions/s1', windowId: 1, active: true },
        ]);
      const tabsSendMessage = vi.fn().mockResolvedValue(activeStatus);
      const runtimeSendMessage = vi
        .fn()
        .mockRejectedValue(new Error('Could not establish connection. Receiving end does not exist.'));

      const mockChrome = createMockChrome({
        tabs: {
          query: tabsQuery,
          sendMessage: tabsSendMessage,
          captureVisibleTab: vi.fn(),
          onActivated: {
            addListener: vi.fn((cb) => {
              onActivatedCb = cb;
            }),
          },
          onUpdated: {
            addListener: vi.fn((cb) => {
              onUpdatedCb = cb;
            }),
          },
        },
        windows: {
          WINDOW_ID_NONE: -1,
          onFocusChanged: {
            addListener: vi.fn((cb) => {
              onFocusChangedCb = cb;
            }),
          },
        },
        runtime: {
          sendMessage: runtimeSendMessage,
          onMessage: { addListener: vi.fn() },
        },
      });

      registerBackgroundListeners(mockChrome);
      expect(onActivatedCb).toBeDefined();
      expect(onUpdatedCb).toBeDefined();
      expect(onFocusChangedCb).toBeDefined();

      // 1. tabs.onActivated pushes status (and swallows "Receiving end does not exist" rejection)
      onActivatedCb!({ tabId: 7, windowId: 1 });
      await vi.waitFor(() => {
        expect(runtimeSendMessage).toHaveBeenCalledTimes(1);
      });
      expect(runtimeSendMessage).toHaveBeenLastCalledWith({
        type: 'CLASSROOM_STATE_UPDATED',
        status: activeStatus,
      });

      // 2. Inactive tab onUpdated is ignored
      onUpdatedCb!(99, { status: 'complete', url: 'https://classroom.google.com/' }, {
        id: 99,
        active: false,
      });
      // Active tab onUpdated with status:'loading' and no url is ignored
      onUpdatedCb!(7, { status: 'loading' }, { id: 7, active: true });
      // WINDOW_ID_NONE (-1) onFocusChanged is ignored
      onFocusChangedCb!(-1);

      await Promise.resolve();
      await Promise.resolve();
      expect(runtimeSendMessage).toHaveBeenCalledTimes(1);

      // 3. Active tab onUpdated with status:'complete' pushes updated status
      const nonClassroomStatus: ClassroomStatus = {
        onClassroom: false,
        canFillGrade: false,
        canFillComment: false,
        detectedMaxScore: null,
        studentKey: null,
      };
      tabsQuery.mockResolvedValueOnce([
        { id: 8, url: 'https://drive.google.com/file/d/1', windowId: 1, active: true },
      ]);
      onUpdatedCb!(8, { status: 'complete' }, { id: 8, active: true });
      await vi.waitFor(() => {
        expect(runtimeSendMessage).toHaveBeenCalledTimes(2);
      });
      expect(runtimeSendMessage).toHaveBeenLastCalledWith({
        type: 'CLASSROOM_STATE_UPDATED',
        status: nonClassroomStatus,
      });

      // 4. Active tab onUpdated with url change pushes updated status
      tabsQuery.mockResolvedValueOnce([
        { id: 7, url: 'https://classroom.google.com/c/1/a/2/submissions/s2', windowId: 1, active: true },
      ]);
      onUpdatedCb!(
        7,
        { url: 'https://classroom.google.com/c/1/a/2/submissions/s2' },
        { id: 7, active: true },
      );
      await vi.waitFor(() => {
        expect(runtimeSendMessage).toHaveBeenCalledTimes(3);
      });
      expect(runtimeSendMessage).toHaveBeenLastCalledWith({
        type: 'CLASSROOM_STATE_UPDATED',
        status: activeStatus,
      });

      // 5. windows.onFocusChanged with real windowId pushes updated status
      onFocusChangedCb!(2);
      await vi.waitFor(() => {
        expect(runtimeSendMessage).toHaveBeenCalledTimes(4);
      });

      // 6. Direct pushActiveTabStatus helper works even when runtime.sendMessage throws synchronously
      runtimeSendMessage.mockImplementationOnce(() => {
        throw new Error('Receiving end does not exist');
      });
      await expect(pushActiveTabStatus(mockChrome)).resolves.toBeUndefined();
      expect(runtimeSendMessage).toHaveBeenCalledTimes(5);
    });

    it('ignores privileged runtime requests sent from content scripts (sender.tab set)', () => {
      let onMessageCb:
        | ((message: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void)
        | undefined;
      const captureVisibleTab = vi.fn();
      const mockChrome = createMockChrome({
        runtime: {
          onMessage: {
            addListener: vi.fn((cb) => {
              onMessageCb = cb;
            }),
          },
          sendMessage: vi.fn(),
        },
        tabs: {
          query: vi.fn(),
          sendMessage: vi.fn(),
          captureVisibleTab,
        },
      });

      registerBackgroundListeners(mockChrome);
      const sendResponse = vi.fn();
      const handled = onMessageCb?.(
        { type: 'CAPTURE_ACTIVE_TAB' },
        { tab: { id: 9, url: 'https://classroom.google.com/' } },
        sendResponse,
      );

      expect(handled).toBe(false);
      expect(captureVisibleTab).not.toHaveBeenCalled();
      expect(sendResponse).not.toHaveBeenCalled();
    });

    it('NAVIGATE_CLASSROOM_URL updates Classroom tab for classroom.google.com URLs and rejects non-Classroom URLs or content-script senders', async () => {
      const update = vi.fn().mockResolvedValue({ id: 12 });
      const query = vi
        .fn()
        .mockResolvedValue([{ id: 12, url: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu2', active: true }]);
      const mockChrome = createMockChrome({
        tabs: {
          query,
          sendMessage: vi.fn(),
          captureVisibleTab: vi.fn(),
          update,
        },
      });

      const targetUrl = 'https://classroom.google.com/u/0/g/tg/C1/A2/stu1';
      expect(
        await handleRuntimeRequest({ type: 'NAVIGATE_CLASSROOM_URL', url: targetUrl }, mockChrome),
      ).toEqual({ ok: true });
      expect(update).toHaveBeenCalledWith(12, { url: targetUrl });

      // Disallowed URLs must be rejected without calling tabs.update
      update.mockClear();
      expect(
        await handleRuntimeRequest(
          { type: 'NAVIGATE_CLASSROOM_URL', url: 'https://evil.example/steal' },
          mockChrome,
        ),
      ).toEqual({ ok: false });
      expect(
        await handleRuntimeRequest(
          { type: 'NAVIGATE_CLASSROOM_URL', url: 'javascript:alert(1)' },
          mockChrome,
        ),
      ).toEqual({ ok: false });
      expect(update).not.toHaveBeenCalled();

      // Content-script sender (sender.tab set) must also be blocked on NAVIGATE_CLASSROOM_URL
      let onMessageCb:
        | ((message: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void)
        | undefined;
      const guardedChrome = createMockChrome({
        runtime: {
          onMessage: {
            addListener: vi.fn((cb) => {
              onMessageCb = cb;
            }),
          },
          sendMessage: vi.fn(),
        },
        tabs: {
          query,
          sendMessage: vi.fn(),
          captureVisibleTab: vi.fn(),
          update,
        },
      });
      registerBackgroundListeners(guardedChrome);
      const sendResponse = vi.fn();
      expect(
        onMessageCb?.(
          { type: 'NAVIGATE_CLASSROOM_URL', url: targetUrl },
          { tab: { id: 12, url: targetUrl } },
          sendResponse,
        ),
      ).toBe(false);
      expect(update).not.toHaveBeenCalled();
    });
  });
});

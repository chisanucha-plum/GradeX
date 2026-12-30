import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createBridgeServer, handleMcpJsonRpc } from '../server.mjs';

describe('mcp-bridge server (HTTP + MCP JSON-RPC)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('queues a submission over HTTP, exposes it with image block + saved path via MCP, and delivers result back to polling client', async () => {
    const bridge = createBridgeServer({ port: 0 });
    const { url } = await bridge.start();
    cleanups.push(() => bridge.stop());

    // 1. Health check & CORS enforcement
    const healthAllowed = await fetch(`${url}/health`, {
      headers: { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    });
    expect(healthAllowed.status).toBe(200);
    expect(healthAllowed.headers.get('access-control-allow-origin')).toBe(
      'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    );
    expect(await healthAllowed.json()).toEqual({
      ok: true,
      pendingCount: 0,
      latestJobId: null,
    });

    const healthDisallowed = await fetch(`${url}/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(healthDisallowed.status).toBe(403);
    expect(healthDisallowed.headers.get('access-control-allow-origin')).toBeNull();

    // 2. Chrome Side Panel submits screenshot + .py file + active comments
    const postRes = await fetch(`${url}/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject: { id: 's1', name: 'Python พื้นฐาน' },
        assignment: { id: 'a1', name: 'สอบกลางภาค', rubricContext: 'เช็ก 1.1-1.7' },
        activeComments: [
          { id: 'c1', text: 'ยังไม่ใช้ for', scope: 'assignment', scoreMode: 'deduct', scoreValue: 2 },
          { id: 'c2', text: 'อธิบาย f', scope: 'assignment', scoreMode: 'none', scoreValue: 0 },
        ],
        attachments: [
          {
            id: 'att1',
            name: '../nested/shot.png',
            kind: 'image',
            mimeType: 'image/png',
            sizeBytes: 8,
            base64Data: 'iVBORw0KGgo=',
          },
          {
            id: 'att2',
            name: 'main.py',
            kind: 'text',
            mimeType: 'text/x-python',
            sizeBytes: 12,
            textContent: 'print(f"hi")',
          },
        ],
      }),
    });
    expect(postRes.status).toBe(201);
    const { jobId } = (await postRes.json()) as { jobId: string };
    expect(jobId).toBeTruthy();

    // Pending poll before Antigravity responds
    const poll1 = await fetch(`${url}/submissions/${jobId}`);
    expect(await poll1.json()).toEqual({ status: 'pending' });

    // 3. MCP initialize + tools/list
    const initResp = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      bridge,
    );
    expect(initResp?.result?.serverInfo?.name).toBe('classroom-grader');

    const listResp = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      bridge,
    );
    const toolNames = (listResp?.result?.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toEqual(['get_pending_submission', 'submit_grading_result']);

    // 4. Antigravity calls get_pending_submission -> gets metadata JSON + MCP image content block + saved PNG on disk
    const getResp = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_pending_submission', arguments: {} },
      },
      bridge,
    );
    const content = getResp?.result?.content as Array<{
      type: string;
      text?: string;
      data?: string;
      mimeType?: string;
    }>;
    const textBlock = content.find((c) => c.type === 'text')!;
    const imageBlock = content.find((c) => c.type === 'image')!;
    expect(imageBlock).toEqual({
      type: 'image',
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
    });

    const parsedMeta = JSON.parse(textBlock.text!);
    expect(parsedMeta.jobId).toBe(jobId);
    expect(parsedMeta.textAttachments[0].textContent).toBe('print(f"hi")');
    expect(parsedMeta.imagePaths).toHaveLength(1);
    expect(fs.existsSync(parsedMeta.imagePaths[0])).toBe(true);
    expect(parsedMeta.imagePaths[0]).not.toContain('..');

    // 5. Antigravity calls submit_grading_result (filters unknown comment IDs cleanly)
    const submitResp = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'submit_grading_result',
          arguments: {
            jobId,
            selectedCommentIds: ['c2', 'invented-id'],
            summary: 'พบการใช้ f-string แต่โค้ดครบถ้วน',
            suggestedExtraNote: 'อธิบาย f เพิ่มเติม',
          },
        },
      },
      bridge,
    );
    expect(submitResp?.result?.isError).not.toBe(true);
    expect(fs.existsSync(parsedMeta.imagePaths[0])).toBe(false);

    // 6. Side Panel poll receives the validated AiEvaluationResult
    const poll2 = await fetch(`${url}/submissions/${jobId}`);
    expect(await poll2.json()).toEqual({
      status: 'done',
      result: {
        selectedCommentIds: ['c2'],
        summary: 'พบการใช้ f-string แต่โค้ดครบถ้วน',
        suggestedExtraNote: 'อธิบาย f เพิ่มเติม',
      },
    });
  });

  it('cancels pending job and deletes staged image files on DELETE /submissions/:jobId', async () => {
    const bridge = createBridgeServer({ port: 0 });
    const { url } = await bridge.start();
    cleanups.push(() => bridge.stop());

    const postRes = await fetch(`${url}/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        activeComments: [],
        attachments: [
          {
            id: 'att1',
            name: 'temp.png',
            kind: 'image',
            mimeType: 'image/png',
            sizeBytes: 8,
            base64Data: 'iVBORw0KGgo=',
          },
        ],
      }),
    });
    const { jobId } = (await postRes.json()) as { jobId: string };

    const getResp = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_pending_submission', arguments: {} },
      },
      bridge,
    );
    const meta = JSON.parse(
      (getResp?.result?.content as Array<{ type: string; text?: string }>)[0].text!,
    );
    const savedImagePath = meta.imagePaths[0] as string;
    expect(fs.existsSync(savedImagePath)).toBe(true);

    const delRes = await fetch(`${url}/submissions/${jobId}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(fs.existsSync(savedImagePath)).toBe(false);

    const pollAfterCancel = await fetch(`${url}/submissions/${jobId}`);
    expect(await pollAfterCancel.json()).toEqual({ status: 'cancelled' });
  });

  it('records diagnostic events on POST /events and exposes them via GET /events', async () => {
    const bridge = createBridgeServer({ port: 0 });
    const { url } = await bridge.start();
    cleanups.push(() => bridge.stop());

    const postRes = await fetch(`${url}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reason: 'no-files',
        notice: 'ไม่พบไฟล์งานบนหน้า Classroom',
        tone: 'error',
        studentKey: 'stu-2',
      }),
    });
    expect(postRes.status).toBe(201);

    const getRes = await fetch(`${url}/events`);
    expect(getRes.status).toBe(200);
    const data = (await getRes.json()) as { events: Array<Record<string, unknown>> };
    expect(data.events).toHaveLength(1);
    expect(data.events[0]).toMatchObject({
      reason: 'no-files',
      notice: 'ไม่พบไฟล์งานบนหน้า Classroom',
      tone: 'error',
      studentKey: 'stu-2',
    });
  });

  it('blocks cross-origin CSRF POSTs, non-JSON Content-Type, and browser Origin on internal /bridge/* routes', async () => {
    const bridge = createBridgeServer({ port: 0 });
    const { url } = await bridge.start();
    cleanups.push(() => bridge.stop());

    // Disallowed web Origin -> 403
    const evilPost = await fetch(`${url}/submissions`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ attachments: [] }),
    });
    expect(evilPost.status).toBe(403);

    // Simple-request Content-Type: text/plain -> 415
    const plainPost = await fetch(`${url}/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ attachments: [] }),
    });
    expect(plainPost.status).toBe(415);

    // Browser Origin on internal /bridge/pending -> 403 even for localhost/chrome-extension
    const bridgeWithOrigin = await fetch(`${url}/bridge/pending`, {
      headers: { Origin: 'http://localhost:3000' },
    });
    expect(bridgeWithOrigin.status).toBe(403);

    // Malformed percent-encoding in jobId -> 400 (not 500)
    const badPath = await fetch(`${url}/submissions/%E0%A4%A`);
    expect(badPath.status).toBe(400);
  });
});

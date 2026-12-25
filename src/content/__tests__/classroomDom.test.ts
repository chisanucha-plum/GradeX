import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectClassroomContext,
  detectLateSubmission,
  detectMaxScore,
  detectStudentKey,
  collectClassroomFileRefs,
  extractClassroomFileRefs,
  findClassroomAttachmentCards,
  findGradeInput,
  findNextStudentButton,
  findPrivateCommentInput,
  inspectClassroomPage,
  isElementVisible,
} from '../selectors';
import { fillAndOptionallyPostClassroomFields, fillClassroomFields } from '../filler';
import { initClassroomContentScript } from '../index';
import type { RuntimeEvent, RuntimeRequest } from '../../core/types';

function createDoc(html: string): Document {
  const doc = document.implementation.createHTMLDocument('Classroom Test');
  doc.body.innerHTML = html;
  return doc;
}

describe('isElementVisible', () => {
  it('returns true for normal visible elements even in jsdom (0x0 rect)', () => {
    const doc = createDoc('<div><input id="ok" type="text" /></div>');
    const input = doc.getElementById('ok')!;
    expect(isElementVisible(input)).toBe(true);
  });

  it('rejects hidden, aria-hidden, display:none, visibility:hidden, and ancestor-hidden elements', () => {
    const doc = createDoc(`
      <input id="attr-hidden" hidden />
      <input id="aria-hidden" aria-hidden="true" />
      <input id="display-none" style="display: none" />
      <input id="vis-hidden" style="visibility: hidden" />
      <input id="type-hidden" type="hidden" />
      <input id="disabled-in" disabled />
      <input id="readonly-in" readonly />
      <div style="display: none"><input id="anc-display" /></div>
      <div aria-hidden="true"><input id="anc-aria" /></div>
      <div hidden><input id="anc-hidden" /></div>
    `);

    for (const id of [
      'attr-hidden',
      'aria-hidden',
      'display-none',
      'vis-hidden',
      'type-hidden',
      'disabled-in',
      'readonly-in',
      'anc-display',
      'anc-aria',
      'anc-hidden',
    ]) {
      expect(isElementVisible(doc.getElementById(id)!)).toBe(false);
    }
  });
});

describe('Thai Google Classroom Grader fixture', () => {
  const thaiUrl =
    'https://classroom.google.com/c/MTIz/a/NDU2/submissions/by-status/and-sort-name/all/student/stu-01';

  function buildThaiDoc(): Document {
    return createDoc(`
      <header>
        <button aria-haspopup="listbox">สมชาย ใจดี</button>
        <input type="search" aria-label="ค้นหา" />
        <button id="post-btn" type="button">โพสต์</button>
        <button id="return-btn" type="button">ส่งคืน</button>
      </header>
      <aside role="complementary">
        <div class="hidden-decoy" style="display:none">
          <input id="decoy-hidden-grade" aria-label="คะแนน" value="99" />
          <textarea id="decoy-hidden-comment" aria-label="เพิ่มความคิดเห็นส่วนตัว"></textarea>
        </div>
        <div aria-hidden="true">
          <input id="decoy-aria-grade" aria-label="คะแนน" />
        </div>
        <div class="max-points-editor">
          <input id="decoy-max" type="text" aria-label="แก้ไขคะแนนเต็ม" value="10" />
        </div>
        <div class="grade-box">
          <input id="real-grade" type="text" aria-label="คะแนน" />
          <span>/10</span>
        </div>
        <section>
          <h3>ความคิดเห็นส่วนตัว</h3>
          <textarea id="real-comment" aria-label="เพิ่มความคิดเห็นส่วนตัว"></textarea>
        </section>
      </aside>
    `);
  }

  it('detects grade, comment, max score, and ignores hidden/search/max-points decoys', () => {
    const doc = buildThaiDoc();
    const status = inspectClassroomPage(doc, thaiUrl);

    expect(status.onClassroom).toBe(true);
    expect(status.canFillGrade).toBe(true);
    expect(status.canFillComment).toBe(true);
    expect(status.detectedMaxScore).toBe(10);
    expect(status.studentKey).toContain('สมชาย ใจดี');

    expect(findGradeInput(doc)?.id).toBe('real-grade');
    expect(findPrivateCommentInput(doc)?.id).toBe('real-comment');
    expect(detectMaxScore(doc)).toBe(10);
  });

  it('fills grade and comment, dispatches input+change events, and never clicks Post/Return', () => {
    const doc = buildThaiDoc();
    const gradeEl = doc.getElementById('real-grade') as HTMLInputElement;
    const commentEl = doc.getElementById('real-comment') as HTMLTextAreaElement;
    const postBtn = doc.getElementById('post-btn') as HTMLButtonElement;
    const returnBtn = doc.getElementById('return-btn') as HTMLButtonElement;

    const gradeEvents: string[] = [];
    const commentEvents: string[] = [];
    gradeEl.addEventListener('input', () => gradeEvents.push('input'));
    gradeEl.addEventListener('change', () => gradeEvents.push('change'));
    commentEl.addEventListener('input', () => commentEvents.push('input'));
    commentEl.addEventListener('change', () => commentEvents.push('change'));

    const postClickSpy = vi.fn();
    const returnClickSpy = vi.fn();
    postBtn.addEventListener('click', postClickSpy);
    returnBtn.addEventListener('click', returnClickSpy);

    const result = fillClassroomFields(doc, {
      score: 8,
      commentText: 'ส่งงานไม่ครบ',
      commentFillMode: 'replace',
    });

    expect(result).toEqual({
      gradeFilled: true,
      commentFilled: true,
      gradeSkipped: false,
      commentSkipped: false,
      detectedMaxScore: 10,
    });
    expect(gradeEl.value).toBe('8');
    expect(commentEl.value).toBe('ส่งงานไม่ครบ');
    expect(gradeEvents).toEqual(['input', 'change']);
    expect(commentEvents).toEqual(['input', 'change']);
    expect(postClickSpy).not.toHaveBeenCalled();
    expect(returnClickSpy).not.toHaveBeenCalled();
  });
});

describe('English Google Classroom Grader fixture with contenteditable', () => {
  const enUrl = 'https://classroom.google.com/c/111/a/222/submissions/sub-9';

  function buildEnglishDoc(): Document {
    return createDoc(`
      <header>
        <div role="combobox" aria-label="Select student">Alice Wong</div>
        <input aria-label="Search students" type="text" />
        <button id="en-post" type="button">Post</button>
        <button id="en-return" type="button">Return</button>
      </header>
      <main>
        <section class="class-comments">
          <h4>Class comments</h4>
          <div role="textbox" contenteditable="true" id="class-comment" aria-label="Add class comment"></div>
        </section>
        <aside>
          <input id="max-pts" type="number" aria-label="Max points" value="100" />
          <div>
            <input id="en-grade" type="text" aria-label="Grade" />
            <span>/100</span>
          </div>
          <section class="private-comments">
            <h4>Private comments</h4>
            <div role="textbox" contenteditable="true" id="en-private" aria-label="Add private comment"></div>
          </section>
        </aside>
      </main>
    `);
  }

  it('fills grade and contenteditable private comment without touching class comment box', () => {
    const doc = buildEnglishDoc();
    const gradeEl = doc.getElementById('en-grade') as HTMLInputElement;
    const privateEl = doc.getElementById('en-private') as HTMLElement;
    const classCommentEl = doc.getElementById('class-comment') as HTMLElement;
    const postSpy = vi.fn();
    const returnSpy = vi.fn();
    doc.getElementById('en-post')!.addEventListener('click', postSpy);
    doc.getElementById('en-return')!.addEventListener('click', returnSpy);

    const privateEvents: string[] = [];
    privateEl.addEventListener('input', () => privateEvents.push('input'));
    privateEl.addEventListener('change', () => privateEvents.push('change'));

    const status = inspectClassroomPage(doc, enUrl);
    expect(status.detectedMaxScore).toBe(100);
    expect(status.canFillGrade).toBe(true);
    expect(status.canFillComment).toBe(true);

    const result = fillClassroomFields(doc, {
      score: 95,
      commentText: 'Good work!',
      commentFillMode: 'replace',
    });

    expect(result).toEqual({
      gradeFilled: true,
      commentFilled: true,
      gradeSkipped: false,
      commentSkipped: false,
      detectedMaxScore: 100,
    });
    expect(gradeEl.value).toBe('95');
    expect((privateEl.innerText || privateEl.textContent || '').trim()).toBe('Good work!');
    expect((classCommentEl.innerText || classCommentEl.textContent || '').trim()).toBe('');
    expect(privateEvents).toEqual(['input', 'change']);
    expect(postSpy).not.toHaveBeenCalled();
    expect(returnSpy).not.toHaveBeenCalled();
  });

  it('supports append vs replace mode on both textarea and contenteditable', () => {
    const doc = createDoc(`
      <textarea id="ta" aria-label="เพิ่มความคิดเห็นส่วนตัว"></textarea>
    `);
    const ta = doc.getElementById('ta') as HTMLTextAreaElement;
    ta.value = 'ตรวจรอบแรก';

    fillClassroomFields(doc, {
      score: null,
      commentText: 'ส่งงานไม่ครบ',
      commentFillMode: 'append',
    });
    expect(ta.value).toBe('ตรวจรอบแรก\nส่งงานไม่ครบ');

    fillClassroomFields(doc, {
      score: null,
      commentText: 'ส่งงานไม่ครบ',
      commentFillMode: 'replace',
    });
    expect(ta.value).toBe('ส่งงานไม่ครบ');

    const ceDoc = buildEnglishDoc();
    const ce = ceDoc.getElementById('en-private') as HTMLElement;
    ce.textContent = 'ตรวจรอบแรก';

    fillClassroomFields(ceDoc, {
      score: null,
      commentText: 'ส่งงานไม่ครบ',
      commentFillMode: 'append',
    });
    expect((ce.innerText || ce.textContent || '').trim()).toBe('ตรวจรอบแรก\nส่งงานไม่ครบ');

    fillClassroomFields(ceDoc, {
      score: null,
      commentText: 'ส่งงานไม่ครบ',
      commentFillMode: 'replace',
    });
    expect((ce.innerText || ce.textContent || '').trim()).toBe('ส่งงานไม่ครบ');
  });
});

describe('Guards, fallbacks, partial fills, and student key detection', () => {
  it('skips grade input and never writes "NaN" when score is NaN, Infinity, or null', () => {
    const doc = createDoc(`
      <div>
        <input id="grade" type="text" aria-label="Grade" value="7" />
        <span>/10</span>
      </div>
      <textarea id="comment" aria-label="Add private comment"></textarea>
    `);
    const gradeEl = doc.getElementById('grade') as HTMLInputElement;

    for (const badScore of [Number.NaN, Number.POSITIVE_INFINITY, null]) {
      const res = fillClassroomFields(doc, {
        score: badScore,
        commentText: 'อธิบาย f',
        commentFillMode: 'replace',
      });
      expect(res.gradeFilled).toBe(false);
      expect(res.gradeSkipped).toBe(true);
      expect(res.commentFilled).toBe(true);
      expect(gradeEl.value).toBe('7');
      expect(gradeEl.value).not.toContain('NaN');
    }
  });

  it('reports partial fill when only Grade input exists (no Private Comment box)', () => {
    const doc = createDoc(`
      <div>
        <input id="grade" type="text" aria-label="คะแนน" />
        <span>/10</span>
      </div>
    `);

    const result = fillClassroomFields(doc, {
      score: 9,
      commentText: 'ยังไม่ใช้ for',
      commentFillMode: 'replace',
    });

    expect(result).toMatchObject({
      gradeFilled: true,
      commentFilled: false,
      gradeSkipped: false,
      commentSkipped: false,
      detectedMaxScore: 10,
    });
  });

  it('finds unlabeled grade input via /N denominator proximity and comment via section heading', () => {
    const doc = createDoc(`
      <aside>
        <input type="text" aria-label="Search" />
        <div class="score-row">
          <input id="prox-grade" type="text" />
          <span>/20</span>
        </div>
        <section>
          <h3>Private comments</h3>
          <div id="sec-comment" role="textbox" contenteditable="true"></div>
        </section>
      </aside>
    `);

    expect(findGradeInput(doc)?.id).toBe('prox-grade');
    expect(detectMaxScore(doc)).toBe(20);
    expect(findPrivateCommentInput(doc)?.id).toBe('sec-comment');
  });

  it('skips empty comment text and ignores Thai class comment box', () => {
    const doc = createDoc(`
      <section>
        <h3>ความคิดเห็นในชั้นเรียน</h3>
        <textarea id="thai-class-comment" aria-label="เพิ่มความคิดเห็นในชั้นเรียน">existing class</textarea>
      </section>
      <section>
        <h3>ความคิดเห็นส่วนตัว</h3>
        <textarea id="thai-private-comment">เดิม</textarea>
      </section>
    `);

    expect(findPrivateCommentInput(doc)?.id).toBe('thai-private-comment');

    const res = fillClassroomFields(doc, {
      score: null,
      commentText: '   ',
      commentFillMode: 'replace',
    });
    expect(res).toEqual({
      gradeFilled: false,
      commentFilled: false,
      gradeSkipped: true,
      commentSkipped: true,
      detectedMaxScore: null,
    });
    expect((doc.getElementById('thai-private-comment') as HTMLTextAreaElement).value).toBe('เดิม');
    expect((doc.getElementById('thai-class-comment') as HTMLTextAreaElement).value).toBe('existing class');
  });

  it('matches "Points out of 100", "Score out of 10", and "คะแนน (คะแนนเต็ม 10)" while excluding max-points editors', () => {
    const enDoc = createDoc(`
      <aside>
        <input id="edit-max" type="text" aria-label="Edit max points" value="100" />
        <input id="total-pts" type="text" aria-label="Total points" value="100" />
        <div>
          <input id="points-out-of" type="text" aria-label="Points out of 100" />
          <span>/100</span>
        </div>
      </aside>
    `);
    expect(findGradeInput(enDoc)?.id).toBe('points-out-of');

    const scoreOutOfDoc = createDoc(`
      <aside>
        <input id="edit-pts" type="text" aria-label="Edit points" value="10" />
        <div>
          <input id="score-out-of" type="text" aria-label="Score out of 10" />
          <span>/10</span>
        </div>
      </aside>
    `);
    expect(findGradeInput(scoreOutOfDoc)?.id).toBe('score-out-of');

    const thDoc = createDoc(`
      <aside>
        <input id="edit-max-th" type="text" aria-label="แก้ไขคะแนนเต็ม" value="10" />
        <input id="standalone-max-th" type="text" aria-label="คะแนนเต็ม" value="10" />
        <div>
          <input id="grade-with-max-th" type="text" aria-label="คะแนน (คะแนนเต็ม 10)" />
          <span>/10</span>
        </div>
      </aside>
    `);
    expect(findGradeInput(thDoc)?.id).toBe('grade-with-max-th');
  });

  it('changes studentKey when URL token or selected student header changes, and returns null off Classroom', () => {
    const doc = createDoc(`
      <header><button aria-haspopup="listbox">Student A</button></header>
      <input aria-label="Grade" /><span>/10</span>
    `);

    const key1 = detectStudentKey(doc, 'https://classroom.google.com/c/1/a/2/submissions/sub-1');
    const key2 = detectStudentKey(doc, 'https://classroom.google.com/c/1/a/2/submissions/sub-2');
    expect(key1).toBeTruthy();
    expect(key2).toBeTruthy();
    expect(key1).not.toBe(key2);

    doc.querySelector('button')!.textContent = 'Student B';
    const key3 = detectStudentKey(doc, 'https://classroom.google.com/c/1/a/2/submissions/sub-2');
    expect(key3).not.toBe(key2);

    expect(detectStudentKey(doc, 'https://example.com/c/1/a/2')).toBeNull();
    expect(inspectClassroomPage(doc, 'https://example.com/').onClassroom).toBe(false);
  });
});

describe('Content script controller (index.ts)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('handles PING_STATUS, FILL_CLASSROOM, and emits debounced CLASSROOM_STATE_UPDATED only on change', async () => {
    const doc = createDoc(`
      <header><button aria-haspopup="listbox">Student 1</button></header>
      <div><input id="g" aria-label="Grade" /><span>/10</span></div>
    `);
    let currentHref = 'https://classroom.google.com/c/1/a/2/submissions/s1';

    type Listener = (
      msg: RuntimeRequest,
      sender: unknown,
      sendResponse: (res: unknown) => void,
    ) => void;
    let registeredListener: Listener | null = null;
    const sentEvents: RuntimeEvent[] = [];

    const controller = initClassroomContentScript({
      doc,
      getHref: () => currentHref,
      onMessageAddListener: (fn) => {
        registeredListener = fn as Listener;
      },
      sendMessage: (evt) => {
        sentEvents.push(evt as RuntimeEvent);
        return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
      },
      debounceMs: 300,
    });

    // Emits initial CLASSROOM_STATE_UPDATED right on startup so open Side Panel clears needsRefresh
    expect(sentEvents).toHaveLength(1);
    expect(sentEvents[0]).toEqual({
      type: 'CLASSROOM_STATE_UPDATED',
      status: expect.objectContaining({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: false,
        detectedMaxScore: 10,
      }),
    });
    expect(sentEvents[0].status.needsRefresh).toBeUndefined();

    const pingResp = vi.fn();
    registeredListener!({ type: 'PING_STATUS' }, null, pingResp);
    expect(pingResp).toHaveBeenCalledWith(
      expect.objectContaining({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: false,
        detectedMaxScore: 10,
      }),
    );

    const fillResp = vi.fn();
    registeredListener!(
      {
        type: 'FILL_CLASSROOM',
        payload: { score: 8, commentText: 'test', commentFillMode: 'replace' },
      },
      null,
      fillResp,
    );
    expect(fillResp).toHaveBeenCalledWith(
      expect.objectContaining({ gradeFilled: true, commentFilled: false }),
    );
    expect((doc.getElementById('g') as HTMLInputElement).value).toBe('8');

    // Mutate unrelated DOM node -> no status change -> no extra event emitted
    const noise = doc.createElement('span');
    noise.textContent = 'hover';
    doc.body.appendChild(noise);
    await vi.advanceTimersByTimeAsync(350);
    expect(sentEvents).toHaveLength(1);

    // Change student header -> should emit 1 new event after 300ms
    doc.querySelector('button')!.textContent = 'Student 2';
    await vi.advanceTimersByTimeAsync(350);
    expect(sentEvents).toHaveLength(2);
    expect(sentEvents[1].type).toBe('CLASSROOM_STATE_UPDATED');
    expect(sentEvents[1].status.studentKey).toContain('Student 2');

    // Change URL -> should emit another event
    currentHref = 'https://classroom.google.com/c/1/a/2/submissions/s2';
    doc.body.appendChild(doc.createElement('div'));
    await vi.advanceTimersByTimeAsync(350);
    expect(sentEvents).toHaveLength(3);

    // Change URL without DOM mutation -> urlInterval (500ms) + debounce (300ms) catches it
    currentHref = 'https://classroom.google.com/c/1/a/2/submissions/s3';
    await vi.advanceTimersByTimeAsync(850);
    expect(sentEvents).toHaveLength(4);
    expect(sentEvents[3].status.studentKey).toContain('submissions/s3');

    controller.cleanup();
  });
});

describe('Material 3 Google Classroom Private comments layouts', () => {
  it('matches contenteditable="plaintext-only" wired via aria-labelledby', () => {
    const doc = createDoc(`
      <aside>
        <div class="grade-card">
          <div>Grade</div>
          <label for="grade-in">Enter grade</label>
          <input id="grade-in" type="text" /><span>/5</span>
        </div>
        <div class="pc-card">
          <div>Private comments</div>
          <span id="pc-lbl">Add private comment...</span>
          <div id="pc-box" contenteditable="plaintext-only" role="textbox" aria-labelledby="pc-lbl"></div>
          <button id="post-btn" type="button" disabled>Post</button>
        </div>
      </aside>
    `);

    const postSpy = vi.fn();
    doc.getElementById('post-btn')!.addEventListener('click', postSpy);

    expect(findGradeInput(doc)?.id).toBe('grade-in');
    expect(findPrivateCommentInput(doc)?.id).toBe('pc-box');

    const result = fillClassroomFields(doc, {
      score: 3,
      commentText: 'ยังไม่มี else',
      commentFillMode: 'append',
    });

    expect(result.gradeFilled).toBe(true);
    expect(result.commentFilled).toBe(true);
    expect(result.detectedMaxScore).toBe(5);
    expect((doc.getElementById('grade-in') as HTMLInputElement).value).toBe('3');
    expect(doc.getElementById('pc-box')!.textContent).toBe('ยังไม่มี else');
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('matches contenteditable="" with sibling placeholder div inside plain <div>Private comments</div> card', () => {
    const doc = createDoc(`
      <div class="sidebar">
        <div class="card">
          <div>Grade</div>
          <input id="grade-in" type="text" aria-label="Enter grade" />
          <span>/5</span>
        </div>
        <div class="card">
          <div class="card-title">Private comments</div>
          <div class="pill-wrapper">
            <span class="floating-placeholder">Add private comment...</span>
            <div id="pc-editor" contenteditable="" role="textbox"></div>
          </div>
          <button id="post-btn" type="button">Post</button>
        </div>
      </div>
    `);

    expect(findGradeInput(doc)?.id).toBe('grade-in');
    expect(findPrivateCommentInput(doc)?.id).toBe('pc-editor');

    const result = fillClassroomFields(doc, {
      score: 3,
      commentText: 'ยังไม่มี else',
      commentFillMode: 'append',
    });
    expect(result.gradeFilled).toBe(true);
    expect(result.commentFilled).toBe(true);
    expect(doc.getElementById('pc-editor')!.textContent).toBe('ยังไม่มี else');
  });

  it('matches bare <textarea> under plain <div>Private comments</div> without aria-label and ignores class comment', () => {
    const doc = createDoc(`
      <div class="sidebar">
        <div class="class-card">
          <div>Class comments</div>
          <textarea id="class-comment"></textarea>
        </div>
        <div class="grade-card">
          <div>Grade</div>
          <input id="grade-in" type="text" aria-label="Enter grade" />
          <span>/5</span>
        </div>
        <div class="private-card">
          <div>Private comments</div>
          <div class="input-pill">
            <div>Add private comment...</div>
            <textarea id="private-ta"></textarea>
          </div>
          <button type="button">Post</button>
        </div>
      </div>
    `);

    expect(findGradeInput(doc)?.id).toBe('grade-in');
    expect(findPrivateCommentInput(doc)?.id).toBe('private-ta');
  });

  it('matches single-line <input type="text"> private comment without confusing it with grade input', () => {
    const doc = createDoc(`
      <div class="sidebar">
        <div class="grade-card">
          <div>Grade</div>
          <input id="grade-in" type="text" aria-label="Enter grade" />
          <span>/5</span>
        </div>
        <div class="private-card">
          <div>Private comments</div>
          <input id="private-input" type="text" placeholder="Add private comment..." />
        </div>
      </div>
    `);

    expect(findGradeInput(doc)?.id).toBe('grade-in');
    expect(findPrivateCommentInput(doc)?.id).toBe('private-input');

    const result = fillClassroomFields(doc, {
      score: 4,
      commentText: 'อธิบาย f',
      commentFillMode: 'replace',
    });
    expect(result.gradeFilled).toBe(true);
    expect(result.commentFilled).toBe(true);
    expect((doc.getElementById('grade-in') as HTMLInputElement).value).toBe('4');
    expect((doc.getElementById('private-input') as HTMLInputElement).value).toBe('อธิบาย f');
  });

  it('matches <div role="textbox"> under Thai plain <div>ความคิดเห็นส่วนตัว</div> while excluding class comment', () => {
    const doc = createDoc(`
      <div class="sidebar">
        <div class="class-card">
          <div>ความคิดเห็นในชั้นเรียน</div>
          <div id="class-box" role="textbox" contenteditable="plaintext-only"></div>
        </div>
        <div class="private-card">
          <div>ความคิดเห็นส่วนตัว</div>
          <div class="pill">
            <span>เพิ่มความคิดเห็นส่วนตัว...</span>
            <div id="thai-private-box" role="textbox" contenteditable="plaintext-only"></div>
          </div>
        </div>
      </div>
    `);

    expect(findPrivateCommentInput(doc)?.id).toBe('thai-private-box');
  });
});

describe('Optional auto-post Private Comment (autoPostComment)', () => {
  it('clicks enabled Private Comment Post button after fill, and never clicks Return or Class Comment Post', async () => {
    const doc = createDoc(`
      <header>
        <button id="return-btn" type="button">Return</button>
      </header>
      <div class="sidebar">
        <div class="class-card">
          <div>Class comments</div>
          <textarea id="class-comment"></textarea>
          <button id="class-post-btn" type="button">Post</button>
        </div>
        <div class="grade-card">
          <div>Grade</div>
          <input id="grade-in" type="text" aria-label="Enter grade" />
          <span>/5</span>
        </div>
        <div class="pc-card">
          <div>Private comments</div>
          <div id="pc-box" contenteditable="plaintext-only" role="textbox" aria-label="Add private comment..."></div>
          <button id="pc-post-btn" type="button" disabled>Post</button>
        </div>
      </div>
    `);

    const pcBox = doc.getElementById('pc-box')!;
    const pcPostBtn = doc.getElementById('pc-post-btn') as HTMLButtonElement;
    const classPostBtn = doc.getElementById('class-post-btn') as HTMLButtonElement;
    const returnBtn = doc.getElementById('return-btn') as HTMLButtonElement;

    // Simulate Classroom enabling Post asynchronously after receiving an input event
    pcBox.addEventListener('input', () => {
      setTimeout(() => {
        pcPostBtn.disabled = false;
      }, 20);
    });

    const pcPostSpy = vi.fn();
    const classPostSpy = vi.fn();
    const returnSpy = vi.fn();
    pcPostBtn.addEventListener('click', pcPostSpy);
    classPostBtn.addEventListener('click', classPostSpy);
    returnBtn.addEventListener('click', returnSpy);

    const result = await fillAndOptionallyPostClassroomFields(
      doc,
      {
        score: 3,
        commentText: 'ยังไม่มี else',
        commentFillMode: 'append',
        autoPostComment: true,
      },
      { maxWaitMs: 300, pollIntervalMs: 10 },
    );

    expect(result.gradeFilled).toBe(true);
    expect(result.commentFilled).toBe(true);
    expect(result.commentPosted).toBe(true);
    expect(pcPostSpy).toHaveBeenCalledTimes(1);
    expect(classPostSpy).not.toHaveBeenCalled();
    expect(returnSpy).not.toHaveBeenCalled();
  });

  it('supports Thai โพสต์ button and reports commentPosted: false when Post remains disabled', async () => {
    const doc = createDoc(`
      <header>
        <button id="return-btn" type="button">ส่งคืน</button>
      </header>
      <div class="pc-card">
        <div>ความคิดเห็นส่วนตัว</div>
        <textarea id="pc-ta" aria-label="เพิ่มความคิดเห็นส่วนตัว"></textarea>
        <button id="thai-post-btn" type="button" aria-disabled="true">โพสต์</button>
      </div>
    `);

    const postSpy = vi.fn();
    const returnSpy = vi.fn();
    doc.getElementById('thai-post-btn')!.addEventListener('click', postSpy);
    doc.getElementById('return-btn')!.addEventListener('click', returnSpy);

    const result = await fillAndOptionallyPostClassroomFields(
      doc,
      {
        score: null,
        commentText: 'ส่งงานไม่ครบ',
        commentFillMode: 'append',
        autoPostComment: true,
      },
      { maxWaitMs: 40, pollIntervalMs: 10 },
    );

    expect(result.commentFilled).toBe(true);
    expect(result.commentPosted).toBe(false);
    expect(postSpy).not.toHaveBeenCalled();
    expect(returnSpy).not.toHaveBeenCalled();
  });

  it('never clicks Post when autoPostComment is false', async () => {
    const doc = createDoc(`
      <div class="pc-card">
        <div>Private comments</div>
        <textarea id="pc-ta" aria-label="Add private comment..."></textarea>
        <button id="pc-post-btn" type="button">Post</button>
      </div>
    `);
    const postSpy = vi.fn();
    doc.getElementById('pc-post-btn')!.addEventListener('click', postSpy);

    const result = await fillAndOptionallyPostClassroomFields(doc, {
      score: null,
      commentText: 'อธิบาย f',
      commentFillMode: 'replace',
      autoPostComment: false,
    });

    expect(result.commentFilled).toBe(true);
    expect(result.commentPosted).toBeUndefined();
    expect(postSpy).not.toHaveBeenCalled();
  });
});

describe('Late submission detection (Done late / ส่งช้า)', () => {
  const url = 'https://classroom.google.com/c/MTIz/a/NDU2/submissions/by-status/all/student/stu-late';

  it('detects Done late in Google Classroom Grader top bar and exposes isLateSubmission: true', () => {
    const doc = createDoc(`
      <header>
        <button aria-haspopup="listbox">Saifa</button>
        <div class="status-group">
          <span>Turned in</span>
          <span>Done late</span>
          <span>Not returned</span>
        </div>
        <button type="button">Return</button>
      </header>
      <aside>
        <div><input id="g" aria-label="Enter grade" /><span>/5</span></div>
      </aside>
    `);

    expect(detectLateSubmission(doc)).toBe(true);
    expect(inspectClassroomPage(doc, url).isLateSubmission).toBe(true);
  });

  it('detects Thai late status chips (ส่งช้า / เสร็จสิ้นล่าช้า / ส่งงานช้า)', () => {
    for (const label of ['ส่งช้า', 'เสร็จสิ้นล่าช้า', 'ส่งงานช้า', 'Turned in late']) {
      const doc = createDoc(`
        <div class="grader-toolbar">
          <span>ส่งแล้ว</span>
          <span>${label}</span>
        </div>
      `);
      expect(detectLateSubmission(doc)).toBe(true);
    }
  });

  it('returns false for on-time submissions and ignores Done late in nav, listbox, private comments, or filenames', () => {
    const doc = createDoc(`
      <nav>
        <div>Done late</div>
      </nav>
      <div role="listbox">
        <div role="option">Other Student - Done late</div>
      </div>
      <header>
        <span>Turned in</span>
        <span>Not returned</span>
        <a href="/file">Done late.png</a>
      </header>
      <aside>
        <div class="grade-card">
          <input id="g" aria-label="Enter grade" /><span>/5</span>
        </div>
        <div class="pc-card">
          <div>Private comments</div>
          <div class="old-comment"><span>ส่งช้า</span></div>
          <textarea aria-label="Add private comment...">Done late</textarea>
        </div>
      </aside>
    `);

    expect(detectLateSubmission(doc)).toBe(false);
    expect(inspectClassroomPage(doc, url).isLateSubmission).toBe(false);
  });
});

describe('Classroom course & assignment context detection', () => {
  it('extracts active courseTitle from breadcrumb matching URL courseId (ignoring left sidebar nav) and assignmentTitle from document.title', () => {
    const doc = createDoc(`
      <nav aria-label="Classes">
        <a href="/c/OTHER1">ม.4/1 คอมพิวเตอร์ประยุกต์ 2 - 2/2569</a>
        <a href="/c/OTHER2">ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 - 2/2569</a>
      </nav>
      <header role="banner">
        <a href="/h">Classroom</a>
        <a href="/c/MTIz"><span>ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569</span><span>ม.4/5</span></a>
      </header>
      <aside>
        <input aria-label="Enter grade" /><span>/5</span>
      </aside>
    `);
    doc.title = 'งานในคาบเรียน คำสั่ง if - ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569 - Google Classroom';

    const href = 'https://classroom.google.com/c/MTIz/a/NDU2/submissions/by-status/all/student/s1';
    const ctx = detectClassroomContext(doc, href);
    expect(ctx).toEqual({
      courseTitle: 'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      assignmentTitle: 'งานในคาบเรียน คำสั่ง if',
    });

    const status = inspectClassroomPage(doc, href);
    expect(status.courseTitle).toBe('ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569');
    expect(status.assignmentTitle).toBe('งานในคาบเรียน คำสั่ง if');
  });

  it('extracts courseTitle and assignmentTitle from /g/tg/<courseId>/<assignmentId> grader URLs and handles generic document.title fallback', () => {
    const doc = createDoc(`
      <header>
        <a href="/u/0/c/C999">ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 - 2/2569</a>
        <a href="/u/0/c/C999/a/A888/details">Lab 03 - Loop & String</a>
      </header>
    `);
    doc.title = 'Google Classroom';

    const href = 'https://classroom.google.com/u/0/g/tg/C999/A888/stu1';
    const ctx = detectClassroomContext(doc, href);
    expect(ctx).toEqual({
      courseTitle: 'ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 - 2/2569',
      assignmentTitle: 'Lab 03 - Loop & String',
    });
  });

  it('returns null context titles off classroom.google.com', () => {
    const doc = createDoc('<div>Other site</div>');
    doc.title = 'Some Document';
    const status = inspectClassroomPage(doc, 'https://example.com/page');
    expect(status.courseTitle).toBeNull();
    expect(status.assignmentTitle).toBeNull();
  });

  it('handles query-parameterized course links (?authuser=0) and does not put course title into assignmentTitle on course-only pages', () => {
    const docWithQuery = createDoc(`
      <header>
        <a href="/u/0/c/MTIz?authuser=0&hl=th">ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569</a>
      </header>
    `);
    docWithQuery.title = 'งานในคาบเรียน คำสั่ง if - ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569 - Google Classroom';
    expect(
      detectClassroomContext(
        docWithQuery,
        'https://classroom.google.com/u/0/c/MTIz/a/NDU2/submissions/s1?authuser=0',
      ),
    ).toEqual({
      courseTitle: 'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      assignmentTitle: 'งานในคาบเรียน คำสั่ง if',
    });

    // Course stream page (/c/MTIz with no header link yet): title belongs to courseTitle, NOT assignmentTitle
    const courseStreamDoc = createDoc('<div>Stream</div>');
    courseStreamDoc.title = 'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569 - Google Classroom';
    expect(
      detectClassroomContext(courseStreamDoc, 'https://classroom.google.com/c/MTIz'),
    ).toEqual({
      courseTitle: 'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      assignmentTitle: null,
    });
  });
});

describe('Next student navigation & autoNextStudent', () => {
  it('finds Next student button in EN, TH, and icon-only chevron pair while never matching Return, Previous, or attachment nav', () => {
    const enDoc = createDoc(`
      <header>
        <div role="combobox">Saifa Sirikaew</div>
        <button id="prev" aria-label="Previous student">&lt;</button>
        <button id="next" aria-label="Next student">&gt;</button>
        <button id="ret">Return</button>
      </header>
      <main>
        <button id="next-file" aria-label="Next attachment">&gt;</button>
      </main>
    `);
    expect(findNextStudentButton(enDoc)?.id).toBe('next');

    const thDoc = createDoc(`
      <header>
        <button id="prev-th" aria-label="นักเรียนก่อนหน้า">&lt;</button>
        <button id="next-th" aria-label="นักเรียนถัดไป">&gt;</button>
        <button id="ret-th">ส่งคืน</button>
      </header>
    `);
    expect(findNextStudentButton(thDoc)?.id).toBe('next-th');

    // Icon-only fallback: 2 icon buttons right after student combobox (< then >)
    const iconDoc = createDoc(`
      <header>
        <div class="student-bar">
          <button aria-haspopup="listbox">Saifa Sirikaew</button>
          <button id="icon-prev" title=""><span>chevron_left</span></button>
          <button id="icon-next" title=""><span>chevron_right</span></button>
        </div>
        <button id="ret2">Return</button>
      </header>
    `);
    expect(findNextStudentButton(iconDoc)?.id).toBe('icon-next');

    // Only Return + Next attachment present -> must return null
    const unsafeDoc = createDoc(`
      <header>
        <button id="prev-only" aria-label="Previous student">&lt;</button>
        <button id="ret-only">Return</button>
      </header>
      <main><button aria-label="Next file">Next</button></main>
    `);
    expect(findNextStudentButton(unsafeDoc)).toBeNull();

    // Next student button inside <nav role="navigation"> (Material 3 Grader top bar)
    const navBarDoc = createDoc(`
      <header>
        <nav role="navigation" aria-label="Student navigation">
          <button aria-haspopup="listbox">Atipat Aissara</button>
          <button id="nav-prev" aria-label="Previous student">&lt;</button>
          <button id="nav-next" aria-label="Next student">&gt;</button>
        </nav>
        <button id="nav-ret">Return</button>
      </header>
    `);
    expect(findNextStudentButton(navBarDoc)?.id).toBe('nav-next');
  });

  it('posts comment then clicks Next student when autoPostComment=true and autoNextStudent=true (never clicks Return)', async () => {
    const doc = createDoc(`
      <header>
        <div role="combobox">Student 1</div>
        <button id="prev" aria-label="Previous student">&lt;</button>
        <button id="next" aria-label="Next student">&gt;</button>
        <button id="ret">Return</button>
      </header>
      <aside>
        <div><input id="grade" aria-label="Enter grade" /><span>/5</span></div>
        <div class="pc">
          <div>Private comments</div>
          <div id="comment" contenteditable="plaintext-only" role="textbox" aria-label="Add private comment..."></div>
          <button id="post" disabled>Post</button>
        </div>
      </aside>
    `);

    const events: string[] = [];
    const gradeInput = doc.getElementById('grade') as HTMLInputElement;
    const commentEl = doc.getElementById('comment') as HTMLElement;
    const postBtn = doc.getElementById('post') as HTMLButtonElement;
    const nextBtn = doc.getElementById('next') as HTMLButtonElement;
    const retBtn = doc.getElementById('ret') as HTMLButtonElement;

    gradeInput.addEventListener('blur', () => events.push('grade-blur'));
    commentEl.addEventListener('input', () => {
      postBtn.disabled = false;
    });
    postBtn.addEventListener('click', () => {
      events.push('post');
      commentEl.textContent = '';
    });
    nextBtn.addEventListener('click', () => events.push('next'));
    retBtn.addEventListener('click', () => events.push('return'));

    const res = await fillAndOptionallyPostClassroomFields(
      doc,
      {
        score: 4,
        commentText: 'ยังไม่ใช้ for',
        commentFillMode: 'append',
        autoPostComment: true,
        autoNextStudent: true,
      },
      { maxWaitMs: 50, pollIntervalMs: 5, postSettleMaxWaitMs: 50, scoreSettleDelayMs: 5, nextStudentDelayMs: 5 },
    );

    expect(res.gradeFilled).toBe(true);
    expect(res.commentFilled).toBe(true);
    expect(res.commentPosted).toBe(true);
    expect(res.movedToNextStudent).toBe(true);
    expect(events).toContain('post');
    expect(events).toContain('next');
    expect(events.indexOf('post')).toBeLessThan(events.indexOf('next'));
    expect(events).not.toContain('return');
  });

  it('blurs grade and clicks Next student on score-only fill when autoNextStudent=true and autoPostComment=false', async () => {
    const doc = createDoc(`
      <header>
        <button id="next" aria-label="Next student">&gt;</button>
        <button id="ret">Return</button>
      </header>
      <aside>
        <div><input id="grade" aria-label="Enter grade" /><span>/5</span></div>
      </aside>
    `);
    const events: string[] = [];
    doc.getElementById('grade')!.addEventListener('blur', () => events.push('blur'));
    doc.getElementById('next')!.addEventListener('click', () => events.push('next'));

    const res = await fillAndOptionallyPostClassroomFields(
      doc,
      {
        score: 5,
        commentText: '',
        commentFillMode: 'append',
        autoPostComment: false,
        autoNextStudent: true,
      },
      { scoreSettleDelayMs: 5, nextStudentDelayMs: 5 },
    );

    expect(res.gradeFilled).toBe(true);
    expect(res.movedToNextStudent).toBe(true);
    expect(events).toEqual(['blur', 'next']);
  });

  it('does NOT click Next student when comment is filled but unposted (autoPostComment=false) or when Next button is disabled', async () => {
    const doc = createDoc(`
      <header>
        <button id="next" aria-label="Next student">&gt;</button>
      </header>
      <aside>
        <div><input id="grade" aria-label="Enter grade" /><span>/5</span></div>
        <div class="pc">
          <div>Private comments</div>
          <textarea id="comment" aria-label="Add private comment..."></textarea>
          <button id="post">Post</button>
        </div>
      </aside>
    `);
    const nextClick = vi.fn();
    doc.getElementById('next')!.addEventListener('click', nextClick);

    const unpostedRes = await fillAndOptionallyPostClassroomFields(
      doc,
      {
        score: 4,
        commentText: 'ยังไม่ใช้ for',
        commentFillMode: 'append',
        autoPostComment: false,
        autoNextStudent: true,
      },
      { scoreSettleDelayMs: 5, nextStudentDelayMs: 5 },
    );
    expect(unpostedRes.commentFilled).toBe(true);
    expect(unpostedRes.movedToNextStudent).toBe(false);
    expect(nextClick).not.toHaveBeenCalled();

    // Last student (disabled next button) on score-only
    (doc.getElementById('next') as HTMLButtonElement).disabled = true;
    const lastRes = await fillAndOptionallyPostClassroomFields(
      doc,
      {
        score: 5,
        commentText: '',
        commentFillMode: 'append',
        autoPostComment: false,
        autoNextStudent: true,
      },
      { scoreSettleDelayMs: 5, nextStudentDelayMs: 5 },
    );
    expect(lastRes.gradeFilled).toBe(true);
    expect(lastRes.movedToNextStudent).toBe(false);
    expect(nextClick).not.toHaveBeenCalled();
  });

  it('initClassroomContentScript handles FILL_CLASSROOM asynchronously when autoNextStudent=true even if autoPostComment=false', async () => {
    const doc = createDoc(`
      <header><button id="next" aria-label="Next student">&gt;</button></header>
      <aside><div><input id="grade" aria-label="Enter grade" /><span>/5</span></div></aside>
    `);
    const nextClick = vi.fn();
    doc.getElementById('next')!.addEventListener('click', nextClick);

    let handler!: (
      message: RuntimeRequest,
      sender: unknown,
      sendResponse: (res: unknown) => void,
    ) => boolean | void;

    const controller = initClassroomContentScript({
      doc,
      win: window,
      getHref: () => 'https://classroom.google.com/c/1/a/2/submissions/s1',
      onMessageAddListener: (fn) => {
        handler = fn;
      },
      sendMessage: vi.fn(),
    });

    const response = await new Promise<unknown>((resolve) => {
      const keepAlive = handler(
        {
          type: 'FILL_CLASSROOM',
          payload: {
            score: 5,
            commentText: '',
            commentFillMode: 'append',
            autoPostComment: false,
            autoNextStudent: true,
          },
        },
        {},
        resolve,
      );
      expect(keepAlive).toBe(true);
    });

    controller.cleanup();
    expect(response).toEqual(
      expect.objectContaining({ gradeFilled: true, movedToNextStudent: true }),
    );
    expect(nextClick).toHaveBeenCalledTimes(1);
  });
});

describe('extractClassroomFileRefs & EXTRACT_CLASSROOM_FILES', () => {
  it('extracts Drive files, preview iframes, Google Docs, and data-drive-id cards with authuser while deduplicating and ignoring avatars/nav/numeric IDs', () => {
    const doc = createDoc(`
      <nav>
        <a href="https://drive.google.com/file/d/1NavShouldBeIgnoredABCDEFG12345/view">nav-file.png</a>
      </nav>
      <header>
        <img src="https://lh3.googleusercontent.com/a/ACg8ocAvatarShouldIgnore123456=s32" alt="avatar" />
      </header>
      <main>
        <iframe src="https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz11/preview?authuser=1"></iframe>
      </main>
      <aside>
        <div role="list">
          <div role="listitem" data-id="98765432109876543210">Numeric ID not Drive</div>
          <a href="https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz11/view?usp=drive_web">code_main.png</a>
          <div data-drive-id="1OutputImageDriveIdABCDEFG22" title="output_result.png">output_result.png</div>
          <a href="https://docs.google.com/document/d/1GoogleDocReportIdABCDEFG33/edit">report.docx</a>
          <div role="option" data-id="1PythonSourceDriveIdABCDEF44">midterm.py</div>
          <a href="https://colab.research.google.com/drive/1ColabNotebookDriveIdABCDE66#scrollTo=abc">Patcharada23.ipynb</a>
          <a href="https://drive.google.com/open?id=1HiddenFileShouldIgnoreABC55" style="display: none">hidden.png</a>
        </div>
      </aside>
    `);

    const refs = extractClassroomFileRefs(
      doc,
      'https://classroom.google.com/u/1/g/tg/C123/A456/stu1',
    );

    expect(refs).toEqual([
      {
        driveId: '1AbCdEfGhIjKlMnOpQrStUvWxYz11',
        kind: 'drive',
        name: 'code_main.png',
        authuser: '1',
      },
      {
        driveId: '1OutputImageDriveIdABCDEFG22',
        kind: 'drive',
        name: 'output_result.png',
        authuser: '1',
      },
      {
        driveId: '1GoogleDocReportIdABCDEFG33',
        kind: 'gdoc',
        name: 'report.docx',
        authuser: '1',
      },
      {
        driveId: '1PythonSourceDriveIdABCDEF44',
        kind: 'drive',
        name: 'midterm.py',
        authuser: '1',
      },
      {
        driveId: '1ColabNotebookDriveIdABCDE66',
        kind: 'drive',
        name: 'Patcharada23.ipynb',
        authuser: '1',
      },
    ]);
  });

  it('caps extracted refs at 10 and handles EXTRACT_CLASSROOM_FILES in initClassroomContentScript', () => {
    const links = Array.from({ length: 12 }, (_, i) =>
      `<a href="https://drive.google.com/file/d/1DriveFileIdNumber00000000${String(i).padStart(2, '0')}X/view">file-${i + 1}.png</a>`,
    ).join('');
    const doc = createDoc(`<aside>${links}</aside>`);

    let handler!: (
      message: RuntimeRequest,
      sender: unknown,
      sendResponse: (res: unknown) => void,
    ) => boolean | void;

    const controller = initClassroomContentScript({
      doc,
      win: window,
      getHref: () => 'https://classroom.google.com/c/1/a/2/submissions/s1?authuser=2',
      onMessageAddListener: (fn) => {
        handler = fn;
      },
      sendMessage: vi.fn(),
    });

    let received: unknown;
    handler({ type: 'EXTRACT_CLASSROOM_FILES' }, {}, (res) => {
      received = res;
    });
    controller.cleanup();

    expect(Array.isArray(received)).toBe(true);
    expect(received as unknown[]).toHaveLength(10);
    expect((received as Array<{ driveId: string; authuser?: string }>)[0]).toMatchObject({
      driveId: '1DriveFileIdNumber0000000000X',
      authuser: '2',
    });
  });

  it('cycles through variable N right-sidebar file cards to collect every Drive iframe ID without clicking Return, Post, or See history', async () => {
    const driveIds = [
      '1MidtermCodePart1DriveIdAAA11',
      '1MidtermCodePart2DriveIdBBB22',
      '1MidtermOutputImgDriveIdCCC33',
      '1MidtermExtraShotDriveIdDDD44',
    ];
    const doc = createDoc(`
      <header>
        <button id="ret">Return</button>
      </header>
      <main>
        <iframe id="preview" src="https://drive.google.com/file/d/${driveIds[0]}/preview"></iframe>
      </main>
      <aside>
        <div>Grade and feedback</div>
        <button id="history">See history</button>
        <div role="listbox" class="files">
          <div role="option" id="f0" aria-selected="true">midterm_1.png</div>
          <div role="option" id="f1" aria-selected="false">midterm_2.png</div>
          <div role="option" id="f2" aria-selected="false">midterm_output.png</div>
          <div role="option" id="f3" aria-selected="false">midterm_4.png</div>
        </div>
        <div class="grade-box"><input id="grade" aria-label="Enter grade" /><span>/10</span></div>
        <div class="pc-box">
          <div>Private comments</div>
          <textarea aria-label="Add private comment..."></textarea>
          <button id="post">Post</button>
        </div>
        <button id="bank">Comment bank</button>
      </aside>
    `);

    const forbiddenSpy = vi.fn();
    doc.getElementById('ret')!.addEventListener('click', forbiddenSpy);
    doc.getElementById('history')!.addEventListener('click', forbiddenSpy);
    doc.getElementById('post')!.addEventListener('click', forbiddenSpy);
    doc.getElementById('bank')!.addEventListener('click', forbiddenSpy);

    const preview = doc.getElementById('preview') as HTMLIFrameElement;
    const cards = driveIds.map((_, idx) => doc.getElementById(`f${idx}`)!);
    cards.forEach((card, idx) => {
      card.addEventListener('click', () => {
        cards.forEach((c, i) => c.setAttribute('aria-selected', String(i === idx)));
        setTimeout(() => {
          preview.setAttribute('src', `https://drive.google.com/file/d/${driveIds[idx]}/preview`);
        }, 5);
      });
    });

    expect(findClassroomAttachmentCards(doc).map((el) => el.id)).toEqual(['f0', 'f1', 'f2', 'f3']);

    const refs = await collectClassroomFileRefs(
      doc,
      'https://classroom.google.com/u/1/g/tg/C1/A2/stu1',
      { perCardTimeoutMs: 200, pollIntervalMs: 5 },
    );

    expect(refs).toEqual([
      { driveId: driveIds[0], kind: 'drive', name: 'midterm_1.png', authuser: '1' },
      { driveId: driveIds[1], kind: 'drive', name: 'midterm_2.png', authuser: '1' },
      { driveId: driveIds[2], kind: 'drive', name: 'midterm_output.png', authuser: '1' },
      { driveId: driveIds[3], kind: 'drive', name: 'midterm_4.png', authuser: '1' },
    ]);
    expect(forbiddenSpy).not.toHaveBeenCalled();
    expect(doc.getElementById('f3')!.getAttribute('aria-selected')).toBe('true');
  });

  it('finds real Google Classroom Material 3 <li role="option" data-attachment-id> items regardless of Grade input nesting depth', async () => {
    const driveIds = [
      '1RealClassroomImgOneDriveIdAAA11',
      '1RealClassroomImgTwoDriveIdBBB22',
      '1RealClassroomOutputDriveIdCCC33',
    ];
    const doc = createDoc(`
      <main>
        <iframe id="pv" src="https://drive.google.com/file/d/${driveIds[0]}/preview"></iframe>
      </main>
      <div class="right-panel">
        <ul role="listbox">
          <li tabindex="0" role="option" aria-selected="true" data-attachment-id="57275274899" data-attachment-type="1">
            <span><span>กลางภา1.PNG</span></span>
          </li>
          <li tabindex="-1" role="option" aria-selected="false" data-attachment-id="57275274900" data-attachment-type="1">
            <span><span>กลางภา2.PNG</span></span>
          </li>
          <li tabindex="-1" role="option" aria-selected="false" data-attachment-id="57275274901" data-attachment-type="1">
            <span><span>กลางภา3.PNG</span></span>
          </li>
        </ul>
        <div><div><div><div><div><div><div><div>
          <input aria-label="Enter grade" /><span>/10</span>
        </div></div></div></div></div></div></div></div>
      </div>
    `);

    const pv = doc.getElementById('pv') as HTMLIFrameElement;
    const items = Array.from(doc.querySelectorAll('li[data-attachment-id]')) as HTMLElement[];
    items.forEach((item, idx) => {
      item.addEventListener('click', () => {
        items.forEach((el, i) => el.setAttribute('aria-selected', String(i === idx)));
        pv.setAttribute('src', `https://drive.google.com/file/d/${driveIds[idx]}/preview`);
      });
    });

    expect(findClassroomAttachmentCards(doc)).toHaveLength(3);
    const refs = await collectClassroomFileRefs(
      doc,
      'https://classroom.google.com/u/0/g/tg/C1/A2/s1',
      { perCardTimeoutMs: 200, pollIntervalMs: 5 },
    );
    expect(refs).toEqual([
      { driveId: driveIds[0], kind: 'drive', name: 'กลางภา1.PNG', authuser: '0' },
      { driveId: driveIds[1], kind: 'drive', name: 'กลางภา2.PNG', authuser: '0' },
      { driveId: driveIds[2], kind: 'drive', name: 'กลางภา3.PNG', authuser: '0' },
    ]);
  });

  it('keeps detectStudentKey stable across attachment query switches and suppresses CLASSROOM_STATE_UPDATED during EXTRACT_CLASSROOM_FILES even if pathname changes', async () => {
    const driveIds = ['1StableTestDriveIdAAA11', '1StableTestDriveIdBBB22'];
    let currentHref = 'https://classroom.google.com/u/0/g/tg/C1/A2/sub1/file1?att=1';
    const doc = createDoc(`
      <header><button aria-haspopup="listbox">Atipat Aissara</button></header>
      <main><iframe id="pv" src="https://drive.google.com/file/d/${driveIds[0]}/preview"></iframe></main>
      <aside>
        <ul>
          <li role="option" aria-selected="true" data-attachment-id="101">กลางภา1.PNG</li>
          <li role="option" aria-selected="false" data-attachment-id="102">กลางภา2.PNG</li>
        </ul>
        <input aria-label="Enter grade" /><span>/10</span>
      </aside>
    `);

    // Switching viewer query (?att=1 -> ?att=2) keeps studentKey identical; switching submissionId/#u= changes it.
    expect(
      detectStudentKey(doc, 'https://classroom.google.com/u/0/g/tg/C1/A2/sub1?att=1'),
    ).toBe(
      detectStudentKey(doc, 'https://classroom.google.com/u/0/g/tg/C1/A2/sub1?att=2'),
    );
    expect(
      detectStudentKey(doc, 'https://classroom.google.com/u/0/g/tg/C1/A2/sub1#u=111'),
    ).not.toBe(
      detectStudentKey(doc, 'https://classroom.google.com/u/0/g/tg/C1/A2/sub1#u=222'),
    );

    const pv = doc.getElementById('pv') as HTMLIFrameElement;
    const items = Array.from(doc.querySelectorAll('li[data-attachment-id]')) as HTMLElement[];
    items.forEach((item, idx) => {
      item.addEventListener('click', () => {
        items.forEach((el, i) => el.setAttribute('aria-selected', String(i === idx)));
        currentHref = `https://classroom.google.com/u/0/g/tg/C1/A2/sub1/file${idx + 1}?att=${idx + 1}`;
        setTimeout(() => {
          pv.setAttribute('src', `https://drive.google.com/file/d/${driveIds[idx]}/preview`);
        }, 10);
      });
    });

    let handler!: (
      message: RuntimeRequest,
      sender: unknown,
      sendResponse: (res: unknown) => void,
    ) => boolean | void;
    const sendMessage = vi.fn();
    const controller = initClassroomContentScript({
      doc,
      win: window,
      getHref: () => currentHref,
      debounceMs: 5,
      urlPollMs: 5,
      onMessageAddListener: (fn) => {
        handler = fn;
      },
      sendMessage,
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);

    let midCyclePing: unknown;
    const refs = await new Promise<unknown>((resolve) => {
      const keepAlive = handler({ type: 'EXTRACT_CLASSROOM_FILES' }, {}, resolve);
      expect(keepAlive).toBe(true);
      // Ping while mid-cycle on /file2 -> must still report /file1 stable studentKey
      handler({ type: 'PING_STATUS' }, {}, (res) => {
        midCyclePing = res;
      });
    });

    await new Promise((r) => setTimeout(r, 30));
    controller.cleanup();

    expect(refs).toHaveLength(2);
    expect((midCyclePing as { studentKey: string }).studentKey).toContain('/file1|');
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('does not emit spurious CLASSROOM_STATE_UPDATED after SET_AGENT_CURSOR scanning leaves URL on another attachment', async () => {
    let currentHref = 'https://classroom.google.com/u/0/g/tg/C1/A2/sub1/file1';
    const doc = createDoc(`
      <header><button aria-haspopup="listbox">Atipat Aissara</button></header>
      <aside><input aria-label="Enter grade" /><span>/10</span></aside>
    `);

    let handler!: (
      message: RuntimeRequest,
      sender: unknown,
      sendResponse: (res: unknown) => void,
    ) => boolean | void;
    const sendMessage = vi.fn();
    const controller = initClassroomContentScript({
      doc,
      win: window,
      getHref: () => currentHref,
      debounceMs: 5,
      urlPollMs: 5,
      onMessageAddListener: (fn) => {
        handler = fn;
      },
      sendMessage,
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    handler({ type: 'SET_AGENT_CURSOR', active: true, label: 'กำลังตรวจงาน...' }, {}, () => {});
    currentHref = 'https://classroom.google.com/u/0/g/tg/C1/A2/sub1/file2';
    handler({ type: 'SET_AGENT_CURSOR', active: false }, {}, () => {});

    // Trigger a DOM mutation after scanning stops — must NOT emit a false student switch.
    doc.body.appendChild(doc.createElement('span'));
    await new Promise((r) => setTimeout(r, 30));
    controller.cleanup();

    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('extracts studentName and studentUrl from Classroom header picker without matching Return or nav buttons', () => {
    const href = 'https://classroom.google.com/u/0/g/tg/C1/A2/stu1';
    const comboboxDoc = createDoc(`
      <header>
        <div role="combobox">Atipat Aissara</div>
        <button aria-label="Previous student">&lt;</button>
        <button aria-label="Next student">&gt;</button>
        <button>Return</button>
      </header>
      <aside><input aria-label="Enter grade" /><span>/10</span></aside>
    `);
    const s1 = inspectClassroomPage(comboboxDoc, href);
    expect(s1.studentName).toBe('Atipat Aissara');
    expect(s1.studentUrl).toBe(href);

    const navListboxDoc = createDoc(`
      <header>
        <nav>
          <button aria-haspopup="listbox">  Saifa   Sirikaew </button>
          <button aria-label="Next student">&gt;</button>
        </nav>
      </header>
    `);
    const s2 = inspectClassroomPage(navListboxDoc, href);
    expect(s2.studentName).toBe('Saifa Sirikaew');
    expect(s2.studentUrl).toBe(href);

    const noPickerDoc = createDoc(`
      <header>
        <button aria-haspopup="listbox">Sort by status</button>
        <button aria-haspopup="listbox">เรียงตามสถานะ</button>
        <button aria-haspopup="listbox">ตัวกรอง</button>
        <button>Return</button>
      </header>
    `);
    const s3 = inspectClassroomPage(noPickerDoc, href);
    expect(s3.studentName).toBeNull();

    // Real Thai names containing 'กรอง' or 'เรียง' and Wiz <div role="button" aria-haspopup="listbox"> must NOT be dropped
    const thaiNameDoc1 = createDoc(`
      <header>
        <div role="button" aria-haspopup="listbox">กรองแก้ว สุขใจ</div>
      </header>
    `);
    expect(inspectClassroomPage(thaiNameDoc1, href).studentName).toBe('กรองแก้ว สุขใจ');

    const thaiNameDoc2 = createDoc(`
      <header>
        <div role="combobox">บุญเรียง ใจดี</div>
      </header>
    `);
    expect(inspectClassroomPage(thaiNameDoc2, href).studentName).toBe('บุญเรียง ใจดี');

    // Real Classroom [A-Z] Material Icon sort button placed before the student dropdown must be skipped
    const sortIconBeforeStudentDoc = createDoc(`
      <header>
        <button aria-haspopup="listbox" aria-label="Sort students"><span>sort_by_alpha</span></button>
        <button aria-haspopup="listbox"><span>Atipat Aissara</span><span aria-hidden="true">arrow_drop_down</span></button>
      </header>
    `);
    expect(inspectClassroomPage(sortIconBeforeStudentDoc, href).studentName).toBe('Atipat Aissara');

    // Even a bare sort_by_alpha icon button without aria-label must be rejected
    const bareSortIconDoc = createDoc(`
      <header>
        <button aria-haspopup="listbox"><span>sort_by_alpha</span></button>
        <button aria-haspopup="listbox">Patcharada Test arrow_drop_down</button>
      </header>
    `);
    expect(inspectClassroomPage(bareSortIconDoc, href).studentName).toBe('Patcharada Test');

    const offline = inspectClassroomPage(comboboxDoc, 'https://example.com/');
    expect(offline.studentName).toBeNull();
    expect(offline.studentUrl).toBeNull();
    expect(offline.existingGrade).toBeNull();
  });

  it('detects existingGrade (including 0) and skipOnly advances to Next student without modifying grade or clicking Return', async () => {
    const href = 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-graded';
    const doc = createDoc(`
      <header>
        <button aria-haspopup="listbox">Atipat Aissara</button>
        <button id="next-btn" aria-label="Next student">&gt;</button>
        <button id="return-btn">Return</button>
      </header>
      <aside>
        <input id="grade-in" aria-label="Enter grade" value="0" /><span>/10</span>
        <textarea id="comment-in" aria-label="Add private comment"></textarea>
      </aside>
    `);
    const nextSpy = vi.fn();
    const returnSpy = vi.fn();
    doc.getElementById('next-btn')!.addEventListener('click', nextSpy);
    doc.getElementById('return-btn')!.addEventListener('click', returnSpy);

    expect(inspectClassroomPage(doc, href).existingGrade).toBe(0);
    (doc.getElementById('grade-in') as HTMLInputElement).value = '9.5';
    expect(inspectClassroomPage(doc, href).existingGrade).toBe(9.5);

    const res = await fillAndOptionallyPostClassroomFields(doc, {
      score: null,
      commentText: '',
      commentFillMode: 'replace',
      autoPostComment: false,
      autoNextStudent: true,
      skipOnly: true,
    });
    expect(res.movedToNextStudent).toBe(true);
    expect(res.gradeFilled).toBe(false);
    expect(res.commentFilled).toBe(false);
    expect((doc.getElementById('grade-in') as HTMLInputElement).value).toBe('9.5');
    expect(nextSpy).toHaveBeenCalledTimes(1);
    expect(returnSpy).not.toHaveBeenCalled();

    (doc.getElementById('grade-in') as HTMLInputElement).value = '';
    expect(inspectClassroomPage(doc, href).existingGrade).toBeNull();
  });
});

<p align="center">
  <img src="public/icons/logo.svg" alt="GradeX logo" width="56" height="56" />
</p>

<h1 align="center">GradeX</h1>

<p align="center">
  ส่วนขยาย Chrome Side Panel สำหรับช่วยตรวจงานบน Google Classroom แบบทำงานในเครื่อง<br />
  ไม่เรียก Google Classroom API และไม่กดปุ่มส่งคืน (Return) อัตโนมัติ
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>ภาษาไทย</strong>
</p>

---

## ความสามารถหลัก

- **คลังคอมเมนต์ 3 ระดับ + คำนวณคะแนนอัตโนมัติ:** แยกคอมเมนต์ตามระดับใบงาน รายวิชา และส่วนกลาง รองรับหักคะแนน (`-x`), เพิ่มคะแนน (`+x`), กำหนดคะแนน (`=x`), ปุ่มลัดคะแนน และแก้ไขคะแนนเอง พร้อมปุ่ม **ทำซ้ำ** เพื่อคัดลอกเกณฑ์และคอมเมนต์ของใบงานเดิมได้ทันที
- **กรอกลง Google Classroom โดยตรง:** กรอกช่องคะแนนและ Private Comment ได้ทั้งหน้า UI ภาษาไทยและอังกฤษ (คัดลอกลงคลิปบอร์ดอัตโนมัติหากไม่พบช่อง) รองรับโพสต์คอมเมนต์อัตโนมัติ ไปนักเรียนคนถัดไป ข้ามคนที่มีคะแนนแล้วระหว่างตรวจต่อเนื่อง และจับคู่รายวิชา/ใบงานตามห้องอัตโนมัติ
- **ตรวจจับงานส่งช้า (Done late):** หักคะแนนส่งช้าอัตโนมัติตามค่าที่ตั้งไว้โดยไม่เพิ่มข้อความลงคอมเมนต์ และกดยกเว้นรายบุคคลได้ในคลิกเดียว
- **AI ช่วยประเมิน (เลือกเปิดใช้ได้):** ดึงไฟล์งานจาก Google Drive หรือแคปหน้าจอแท็บปัจจุบัน มาตรวจเทียบกับเกณฑ์และคลังคอมเมนต์แล้วติ๊กรายการที่พบให้ครูตรวจสอบ รองรับรูปภาพ ไฟล์โค้ด Jupyter Notebook (`.ipynb` / Google Colab) Google Docs/Sheets/Slides และ PDF
- **ประวัติการตรวจ & ส่งออกข้อมูล:** บันทึกคะแนนแยกตามห้องและใบงาน ติดป้ายรายการที่ควรเช็กซ้ำ กดเปิดกลับไปหน้านักเรียนคนนั้นได้ทันที พร้อมคัดลอกลง Google Sheets/Excel (TSV) หรือส่งออก CSV
- **เก็บข้อมูลในเครื่อง 100%:** บันทึกใน `chrome.storage.local` แยกคีย์ระหว่างคลังคอมเมนต์ ตั้งค่า AI และประวัติการตรวจ ส่งออก/นำเข้า JSON ได้โดยไม่ติด API Key

## ติดตั้งและเริ่มต้นใช้งาน

ต้องมี **Node.js 20+** และ **Google Chrome**

```bash
git clone https://github.com/chisanucha-plum/GradeX.git
cd GradeX
npm install
npm run build
```

ติดตั้งส่วนขยายใน Chrome:

1. เปิด `chrome://extensions` แล้วเปิด **Developer mode**
2. กด **Load unpacked** และเลือกโฟลเดอร์ `dist/`
3. ปักหมุด **GradeX** เปิดหน้าตรวจงานใน Google Classroom แล้วกดไอคอนเพื่อเปิด Side Panel
4. หากเปิดแท็บ Classroom ค้างไว้ก่อนติดตั้งหรือรีโหลด ให้รีเฟรชแท็บนั้น 1 ครั้ง

## การตั้งค่า AI (ไม่บังคับ)

เข้าไปที่แท็บ **จัดการ & ตั้งค่า -> ตั้งค่า AI**:

| ผู้ให้บริการ | ค่าเริ่มต้น / โมเดล | ไฟล์ที่รองรับ | หมายเหตุ |
| --- | --- | --- | --- |
| **Gemini API** | `gemini-3.5-flash-lite` | รูป, โค้ด, `.ipynb`, PDF | ส่ง `store: false` และบังคับตอบแบบ JSON ใช้ API Key ของผู้ใช้เอง |
| **Local AI** | `http://localhost:11434` (Ollama / OpenAI-compatible) | รูป, โค้ด, `.ipynb` | บน Windows ตั้ง `OLLAMA_ORIGINS=*` แล้วรีสตาร์ท Ollama (งาน PDF ใช้ปุ่มแคปหน้าจอแทน) |
| **Antigravity MCP** | `http://127.0.0.1:18765` (`mcp-bridge/server.mjs`) | รูป, โค้ด, `.ipynb`, PDF | เชื่อมผ่าน local MCP bridge (`node mcp-bridge/server.mjs`) ไม่ต้องใช้ API Key |

## โครงสร้างโปรเจกต์

```text
src/
  models/       โมเดลข้อมูล, ค่าคงที่ และ enum
  core/         คำนวณคะแนน, จัดรูปแบบคอมเมนต์/prompt, ตรวจ schema, storage และ log
  ai/           ตัวอ่านไฟล์ (.ipynb/โค้ด/รูป/PDF) และตัวเชื่อมต่อ Gemini, Local AI, MCP
  content/      ตัวหา element บนหน้า Classroom, ตัวกรอกคะแนน/คอมเมนต์ และเคอร์เซอร์แสดงสถานะ
  background/   MV3 Service Worker (เช็กสถานะแท็บ, ดึงไฟล์จาก Drive, แคปหน้าจอ)
  sidepanel/
    pages/      หน้าหลักแต่ละแท็บ (GradeTab, ManageTab)
    components/ ชิ้นส่วน UI ที่ใช้ซ้ำ (AiAssistBar, HistoryDrawer, BankManager, AiSettings, GeneralBackup)
mcp-bridge/     Localhost MCP bridge server (stdio JSON-RPC + loopback HTTP)
```

## ความเป็นส่วนตัวและความปลอดภัย

- **ไม่ใช้ Google Classroom API:** อ่านเฉพาะหน้าแท็บที่เปิดอยู่และดึงไฟล์แนบผ่านเซสชัน Chrome ของครูเอง
- **ไม่กดปุ่มส่งคืน (`Return` / `ส่งคืน`):** หยุดแค่การกรอกคะแนนและโพสต์คอมเมนต์ ครูเป็นผู้ตรวจสอบและกดส่งคืนเองทุกครั้ง
- **แยกเก็บคีย์ลับชัดเจน:** API Key เก็บแยกใน `chrome.storage.local` และไม่ถูกเขียนลงไฟล์สำรองข้อมูล JSON

## คำสั่งสำหรับนักพัฒนา

```bash
npm test          # รันเทสต์ Vitest ทั้งหมด (unit, DOM fixture, React component)
npm run typecheck # ตรวจสอบ TypeScript
npm run build     # ตรวจ type และ build โฟลเดอร์ dist/
npm run dev       # พรีวิว sidepanel.html ในเบราว์เซอร์
```

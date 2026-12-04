// Nightly backup: logs in as the app user, reads the data, builds the Excel file, emails it.
import fs from "node:fs";
import path from "node:path";

const env = process.env;
const TABLE = env.APP_TABLE || "app_state_hesab";

function fail(msg) {
  console.error("خطا: " + msg); // never print passwords or tokens
  process.exit(1);
}

async function main() {
  const { SUPABASE_URL, SUPABASE_ANON_KEY, APP_EMAIL, APP_PASSWORD } = env;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !APP_EMAIL || !APP_PASSWORD) fail("تنظیمات ناقص است (SUPABASE_URL / ANON_KEY / APP_EMAIL / APP_PASSWORD).");

  let r;
  try {
    r = await fetch(SUPABASE_URL + "/auth/v1/token?grant_type=password", {
      method: "POST",
      headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email: APP_EMAIL, password: APP_PASSWORD }),
    });
  } catch (e) { fail("اتصال به Supabase برقرار نشد."); }
  if (!r.ok) fail("ورود به برنامه ناموفق بود (کد " + r.status + "). نام کاربری یا رمز را در Secrets بررسی کنید.");
  const ses = await r.json();

  try {
    r = await fetch(SUPABASE_URL + "/rest/v1/" + TABLE + "?select=data,updated_at&user_id=eq." + ses.user.id, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + ses.access_token },
    });
  } catch (e) { fail("خواندن داده ناموفق بود (شبکه)."); }
  if (!r.ok) fail("خواندن داده ناموفق بود (کد " + r.status + ").");
  const rows = await r.json();
  if (!rows.length) fail("هیچ داده‌ای برای این کاربر در جدول نیست.");

  const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const a = html.indexOf("/* XLSX-BEGIN */"), b = html.indexOf("/* XLSX-END */");
  if (a < 0 || b < 0) fail("نشانه‌های XLSX در index.html پیدا نشد.");
  const api = new Function(html.slice(a, b) + "\nreturn { buildXlsx, xlsxStamp, xnorm };")();

  const S = api.xnorm(rows[0].data);
  const bytes = api.buildXlsx(S.tx, S, true, true);
  const name = api.xlsxStamp("hesab", "Asia/Tehran");
  console.log("فایل ساخته شد: " + name + " — " + S.tx.length + " تراکنش، " + bytes.length + " بایت");
  if (bytes.length > 24 * 1024 * 1024) fail("حجم فایل از حد مجاز پیوست Gmail (۲۵ مگابایت) نزدیک است.");

  if (env.BACKUP_DRY_RUN === "1") {
    const dir = env.BACKUP_OUT || ".";
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), bytes);
    console.log("حالت آزمایشی: ایمیل ارسال نشد.");
    return;
  }

  const { GMAIL_USER, GMAIL_APP_PASSWORD, BACKUP_TO } = env;
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD || !BACKUP_TO) fail("تنظیمات ایمیل (GMAIL_USER / GMAIL_APP_PASSWORD / BACKUP_TO) ناقص است.");
  const nodemailer = (await import("nodemailer")).default;
  const tr = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD } });
  try {
    await tr.sendMail({
      from: GMAIL_USER,
      to: BACKUP_TO,
      subject: "پشتیبان حسابداری شخصی — " + name.replace(/^hesab_|\.xlsx$/g, ""),
      text: "فایل پشتیبان شبانه‌ی حسابداری شخصی پیوست است.\nتعداد تراکنش‌ها: " + S.tx.length + "\n",
      attachments: [{ filename: name, content: Buffer.from(bytes) }],
    });
  } catch (e) { fail("ارسال ایمیل ناموفق بود. رمز برنامه‌ی Gmail و ایمیل‌ها را بررسی کنید."); }
  console.log("ایمیل ارسال شد.");
}

main().catch((e) => {
  // Print the technical reason (no secrets are ever in these messages) so the failure can be diagnosed from the Actions log.
  const msg = String((e && e.stack) || e).split("\n").slice(0, 4).join(" | ").replace(/eyJ[\w.-]{20,}/g, "***");
  console.error("جزئیات فنی: " + msg);
  fail("خطای پیش‌بینی‌نشده در اجرای پشتیبان.");
});

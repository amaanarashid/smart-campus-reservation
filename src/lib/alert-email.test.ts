import { describe, expect, it } from "vitest";
import { buildAlertEmail, mailConfig } from "./alert-email";

const SITE = "https://campus.example/";
const reminder = {
  to_name: "Aina Rahman", kind: "booking_reminder", title: "Your booking starts soon",
  body: "Room A, Library at 3:00 pm. Check in by 3:10 pm or the room is given to someone else.",
};

describe("buildAlertEmail", () => {
  it("says the same thing as the bell, in plain text and HTML", () => {
    const m = buildAlertEmail(reminder, SITE);
    expect(m.subject).toBe("Your booking starts soon - Campus Reserve");
    for (const part of [m.text, m.html]) {
      expect(part).toContain("Hi Aina Rahman,");
      expect(part).toContain(reminder.body);
      expect(part).toContain("https://campus.example/login");
      expect(part).toContain("Email me too");
    }
  });

  it("never turns typed text into HTML", () => {
    const m = buildAlertEmail({ to_name: "<b>x</b>", kind: "booking_rejected", title: "Booking not approved", body: "Reason: <img src=x onerror=alert(1)> & \"more\"" }, SITE);
    expect(m.html).not.toContain("<img");
    expect(m.html).not.toContain("<b>x");
    expect(m.html).toContain("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;more&quot;");
  });

  it("keeps the subject on one line", () => {
    expect(buildAlertEmail({ ...reminder, title: "Hello\r\nBcc: all@example.com" }, SITE).subject).toBe("Hello Bcc: all@example.com - Campus Reserve");
  });

  it("tells staff why they got it", () => {
    expect(buildAlertEmail({ ...reminder, kind: "staff_cancelled" }, SITE).text).toContain("you look after this room");
    expect(buildAlertEmail(reminder, SITE).text).toContain("you have a booking");
  });

  it("works without a name or a body", () => {
    const m = buildAlertEmail({ to_name: null, kind: "strike", title: "Missed booking", body: null }, SITE);
    expect(m.text.startsWith("Hi,\n")).toBe(true);
    expect(m.text).not.toContain("null");
  });
});

describe("mailConfig", () => {
  it("is off until both parts of the login are there", () => {
    expect(mailConfig({})).toBeNull();
    expect(mailConfig({ SMTP_USER: "a@gmail.com" })).toBeNull();
    expect(mailConfig({ SMTP_USER: "a@gmail.com", SMTP_PASS: "  " })).toBeNull();
  });
  it("defaults to Gmail and drops the spaces in an app password", () => {
    expect(mailConfig({ SMTP_USER: "a@gmail.com", SMTP_PASS: "abcd efgh ijkl mnop" }))
      .toEqual({ host: "smtp.gmail.com", port: 465, user: "a@gmail.com", pass: "abcdefghijklmnop", from: "a@gmail.com" });
  });
});

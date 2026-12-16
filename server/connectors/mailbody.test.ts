import { describe, expect, test } from "bun:test";
import { htmlToText, parseMessage, parseRfc822, sanitizeHtml } from "./mailbody";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/(.{20})/g, "$1\r\n");

describe("mailbody parser", () => {
  test("nested multipart/mixed > related > alternative picks plain and keeps html", () => {
    const raw = [
      "Content-Type: multipart/mixed; boundary=outer", "", "--outer",
      "Content-Type: multipart/related; boundary=\"rel\"", "", "--rel",
      "Content-Type: multipart/alternative; boundary=alt", "", "--alt",
      "Content-Type: text/plain; charset=utf-8", "", "Hello plain", "--alt",
      "Content-Type: text/html; charset=utf-8", "", "<p>Hello <b>html</b></p>", "--alt--", "--rel",
      "Content-Type: image/png", "Content-Transfer-Encoding: base64", "", "iVBORw0KGgo=", "--rel--", "--outer",
      "Content-Type: application/pdf; name=a.pdf", "Content-Disposition: attachment; filename=a.pdf", "Content-Transfer-Encoding: base64", "", "JVBERi0=", "--outer--", "",
    ].join("\r\n");
    const m = parseMessage(raw);
    expect(m.text).toBe("Hello plain");
    expect(m.html).toContain("<b>html</b>");
  });

  test("unquoted content-type params and uppercase header names", () => {
    const raw = "CONTENT-TYPE: multipart/alternative; boundary=abc123; charset=utf-8\n\n--abc123\nContent-Type: text/plain; charset=utf-8\n\nplain\n--abc123--\n";
    expect(parseRfc822(raw)).toBe("plain");
  });

  test("html-only message becomes readable text with line breaks", () => {
    const raw = "Content-Type: text/html; charset=utf-8\r\n\r\n<html><head><style>p{}</style></head><body><p>One&nbsp;line</p><p>Two &amp; three &#8212; x</p></body></html>";
    expect(parseRfc822(raw)).toBe("One line\nTwo & three — x");
  });

  test("quoted-printable with soft breaks and utf-8 multibyte", () => {
    const raw = "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9 is a very long li=\r\nne that continues =E2=80=94 done=\r\n";
    expect(parseRfc822(raw)).toBe("Café is a very long line that continues — done");
  });

  test("windows-1252 and iso-8859-2 charsets", () => {
    const w = "Content-Type: text/plain; charset=windows-1252\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nit=92s =93quoted=94";
    expect(parseRfc822(w)).toBe("it’s “quoted”");
    const i = "Content-Type: text/plain; charset=iso-8859-2\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n=A3=F3d=BC";
    expect(parseRfc822(i)).toBe("Łódź");
  });

  test("unknown charset label falls back instead of throwing", () => {
    const raw = "Content-Type: text/plain; charset=x-bogus\r\nContent-Transfer-Encoding: base64\r\n\r\n" + b64("plain ok");
    expect(parseRfc822(raw)).toBe("plain ok");
  });

  test("base64 with line wraps and stray whitespace", () => {
    const raw = "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n  " + b64("Grüße from base64, long enough to wrap lines") + "\r\n\r\n";
    expect(parseRfc822(raw)).toBe("Grüße from base64, long enough to wrap lines");
  });

  test("text/plain part that is really HTML is treated as html", () => {
    const raw = "Content-Type: text/plain\r\n\r\n<p><strong>Hello</strong></p><p>Body <a href=\"https://x.com/a\">link</a></p><div>end</div>";
    const m = parseMessage(raw);
    expect(m.html).toBeDefined();
    expect(m.text).toContain("Hello");
    expect(m.text).not.toContain("<p>");
  });

  test("partial message with no body part yields empty text, not an error", () => {
    const raw = "Content-Type: multipart/mixed; boundary=zz\r\n\r\n--zz\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\nxx\r\n--zz--\r\n";
    expect(parseMessage(raw)).toEqual({ text: "", html: undefined });
    expect(parseRfc822("Subject: hi\r\n")).toBe("");
  });

  test("plain text keeps line breaks and normalizes CRLF", () => {
    expect(parseRfc822("Content-Type: text/plain\r\n\r\nline1\r\n\r\nline2\r\nline3")).toBe("line1\n\nline2\nline3");
  });

  test("sanitizeHtml strips scripts, handlers and javascript links, forces new-window links", () => {
    const out = sanitizeHtml('<p onclick="x()">hi</p><script>alert(1)</script><iframe src="//e"></iframe><a href="javascript:alert(1)">bad</a><a href="https://ok.com">ok</a>');
    expect(out).not.toMatch(/<script|onclick|<iframe|javascript:/i);
    expect(out).toContain('target="_blank"');
    expect(out).toContain("https://ok.com");
    expect(out).toContain("Content-Security-Policy");
  });

  test("htmlToText keeps links and decodes numeric entities", () => {
    expect(htmlToText('<a href="https://a.com/x?a=1&amp;b=2">go</a> &#x41;&hellip;')).toBe("go (https://a.com/x?a=1&b=2) A…");
  });
});

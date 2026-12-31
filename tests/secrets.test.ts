import { describe, expect, test } from "bun:test";
import {
  detectSecretsInText,
  maskSecretPreview,
  redactSecretsInText,
} from "../src/editor/secrets.ts";

describe("Secret paste detection & redaction", () => {
  test("detects common provider tokens, PEM private keys, JWTs, URL passwords, and assignments", () => {
    const pemKey = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF4c8vFakePemBodyLine1234567890",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const openai = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";
    const google = "AIzaSyD-0123456789012345678901234567890";
    const github = "ghp_0123456789abcdefghijklmnopqr";
    const githubPat = "github_pat_0123456789abcdefghijklmnopqr";
    const aws = "AKIAIOSFODNN7EXAMPLE";
    const slack = "xoxb-1234567890-abcdef123456";
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const url = "https://alice:Sup3rSecretPass99@git.example.com/repo.git";
    const assign = 'SERVICE_PASSWORD="my_s3cr3t_value_998877"';

    const pemHits = detectSecretsInText(pemKey);
    expect(pemHits.map((s) => s.kind)).toEqual(["Private key"]);

    expect(detectSecretsInText(`key=${openai}`).map((s) => s.kind)).toEqual(["API key"]);
    expect(detectSecretsInText(`key=${google}`).map((s) => s.kind)).toEqual(["Google API key"]);
    expect(detectSecretsInText(github).map((s) => s.kind)).toEqual(["GitHub token"]);
    expect(detectSecretsInText(githubPat).map((s) => s.kind)).toEqual(["GitHub token"]);
    expect(detectSecretsInText(aws).map((s) => s.kind)).toEqual(["AWS access key"]);
    expect(detectSecretsInText(slack).map((s) => s.kind)).toEqual(["Slack token"]);
    expect(detectSecretsInText(jwt).map((s) => s.kind)).toEqual(["JWT token"]);

    const urlHits = detectSecretsInText(url);
    expect(urlHits.length).toBe(1);
    expect(urlHits[0]?.kind).toBe("URL password");
    expect(urlHits[0]?.raw).toBe("Sup3rSecretPass99");

    const assignHits = detectSecretsInText(assign);
    expect(assignHits.length).toBe(1);
    expect(assignHits[0]?.kind).toBe("Credential");
    expect(assignHits[0]?.raw).toBe("my_s3cr3t_value_998877");
  });

  test("ignores placeholders, normal code, and UUIDs", () => {
    const sample = [
      'API_KEY="your_api_key_here"',
      'PASSWORD="example_placeholder_value"',
      'SECRET_TOKEN="550e8400-e29b-41d4-a716-446655440000"',
      "const id = '550e8400-e29b-41d4-a716-446655440000';",
      "export function add(a: number, b: number) { return a + b; }",
    ].join("\n");

    expect(detectSecretsInText(sample)).toEqual([]);
  });

  test("keeps bare credentials with labels, Markdown delimiters and matching names", () => {
    for (const line of [
      "password=WinterMeadowLantern(prod)",
      "apiKey: WinterMeadowLantern(staging)",
      "password = WinterMeadowLantern (prod)",
      "const token = WinterMeadowLantern (staging)",
      "| password: WinterMeadowLantern | production |",
      "|apiKey:WinterMeadowLantern|staging|",
      "token: WinterMeadowLantern [prod]",
      "token: WinterMeadowLantern & backup",
      "token: WinterMeadowLantern <staging>",
      "password: WinterMeadowLantern;",
      "class Session {\n  // | password: WinterMeadowLantern | backup |\n}",
      "winterMeadowPassword: WinterMeadowPassword",
      "pendingSecretPaste: PendingSecretPaste",
      "const token = A9bF23cD4eF5aB6c7D();",
      "private token: A9bF23cD4eF5aB6c7D;",
      "capture({ token: A9bF23cD4eF5aB6c7D })",
    ]) {
      const raw = line.match(/[:=] *(\w+)/)![1]!;
      expect(detectSecretsInText(line).map(s => s.raw)).toEqual([raw]);
    }
  });

  test("recognizes source references without exempting the same strings as credentials", () => {
    const source = [
      "private pendingSecretPaste: PendingSecretPaste | null = null;",
      "this.resumeToken = captureAndScrubResumeToken(process.env);",
      "const secrets = detectSecretsInText(normalized);",
      "const token = formatPasteToken(n, lineCount, charCount);",
      "capture({ token: currentSessionToken })",
      "interface Extension { tokenizer: TokenizerExtensionFunction; }",
      "type State = { token: CurrentSessionToken }",
      "type Callback = (token: CurrentSessionToken | undefined) => void;",
      "function getToken(name: string, token: CurrentSessionToken) {",
      "  return { token: currentSessionToken };",
      "}",
      "const map = (key: string, token: RendererTokenMap[K]) => key;",
      "fn({a:1,token: currentSessionToken})",
      "const token = sessionState.currentValue;",
      "const token = currentSessionState.currentValue;",
      'const token = currentSessionToken ?? "";',
      "const token = currentSessionToken",
      "class Session {",
      "  sessionToken = currentSessionToken;",
      "  private token = defaultSessionToken;",
      "  readonly token: CurrentSessionToken",
      "}",
      'switch (key) { case "token":\n  handleSomethingVeryLong(); }',
    ].join("\n");
    expect(detectSecretsInText(source)).toEqual([]);

    for (const assignment of [
      "export API_TOKEN=currentSessionToken",
      "API_TOKEN=currentSessionToken (production)",
      "token = currentSessionToken",
      "token: currentSessionToken",
      'const token = "currentSessionToken";',
      "capture({ token: 'currentSessionToken' })",
      '{"token":"currentSessionToken"}',
      "const password = `currentSessionToken`;",
    ]) {
      const input = `${source}\n${assignment}`;
      expect(redactSecretsInText(input, detectSecretsInText(input))).toBe(
        `${source}\n${assignment.replace("currentSessionToken", "[REDACTED:credential]")}`,
      );
    }
  });

  test("redacts multiple secret spans cleanly without offset drift and masks preview edges", () => {
    const input =
      "export OPENAI_KEY=sk-proj-1234567890abcdefghijklmnop\nDB=postgres://admin:S3cr3tDbPass88@localhost:5432/app\n";
    const secrets = detectSecretsInText(input);
    expect(secrets.length).toBe(2);

    const redacted = redactSecretsInText(input, secrets);
    expect(redacted).toBe(
      "export OPENAI_KEY=[REDACTED:api-key]\nDB=postgres://admin:[REDACTED:url-password]@localhost:5432/app\n",
    );
    expect(redacted).not.toContain("1234567890abcdefghijklmnop");
    expect(redacted).not.toContain("S3cr3tDbPass88");

    const maskedApi = maskSecretPreview(secrets[0]!);
    expect(maskedApi.startsWith("sk-p")).toBe(true);
    expect(maskedApi.endsWith("mnop")).toBe(true);
    expect(maskedApi).not.toContain("1234567890");
    expect(maskedApi).toContain("•");
  });
});

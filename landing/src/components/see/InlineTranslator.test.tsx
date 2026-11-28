import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineTranslator } from "@/components/see/InlineTranslator";
import * as apiModule from "@/lib/api";
import { clearInlineTranslationCache } from "@/lib/translate";

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: vi.fn(),
  };
});

describe("InlineTranslator", () => {
  const mockedApi = vi.mocked(apiModule.api);

  beforeEach(() => {
    clearInlineTranslationCache();
    mockedApi.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("hides the Translate button for English text when targetLang is en", () => {
    const { container } = render(
      <InlineTranslator
        itemId="post:1"
        text="Hey everyone, coffee at Stamba at 7?"
        targetLang="en"
      />,
    );
    expect(container.firstChild).toBeNull();
    expect(mockedApi).not.toHaveBeenCalled();
  });

  it("translates non-English text, toggles Show original, and reuses the itemId:targetLang cache", async () => {
    let resolvePromise!: (value: unknown) => void;
    mockedApi.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePromise = resolve;
        }),
    );

    render(
      <InlineTranslator
        itemId="post:ka-1"
        text="გამარჯობა, შევხვდეთ სტამბაში!"
        targetLang="en"
        label="Translate post"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Translate post/i }));
    expect(screen.getByRole("button", { name: /Translating\.\.\./i })).toBeDisabled();
    expect(mockedApi).toHaveBeenCalledWith("/translate", {
      method: "POST",
      body: { text: "გამარჯობა, შევხვდეთ სტამბაში!", targetLang: "en" },
    });

    resolvePromise({
      translatedText: "Hello, let's meet at Stamba!",
      sourceLang: "ka",
      alreadyInTargetLang: false,
      cached: false,
    });

    await waitFor(() => {
      expect(screen.getByText("Hello, let's meet at Stamba!")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: /Translated from Georgian · Show original/i }),
    ).toBeInTheDocument();

    // Hide original and re-show from cache without calling API again
    fireEvent.click(
      screen.getByRole("button", { name: /Translated from Georgian · Show original/i }),
    );
    expect(screen.queryByText("Hello, let's meet at Stamba!")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Translate post/i }));
    expect(screen.getByText("Hello, let's meet at Stamba!")).toBeInTheDocument();
    expect(mockedApi).toHaveBeenCalledTimes(1);
  });

  it("hides cleanly when backend reports alreadyInTargetLang: true", async () => {
    mockedApi.mockResolvedValueOnce({
      translatedText: "Gamardjoba Tbilisi",
      sourceLang: "en",
      alreadyInTargetLang: true,
      cached: false,
    });

    const { container } = render(
      <InlineTranslator
        itemId="meetup-title:1"
        text="გამარჯობა!"
        targetLang="en"
        label="Translate"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Translate/i }));

    await waitFor(() => {
      expect(container.firstChild).toBeNull();
    });
  });

  it("shows an inline retry message on 503 failure and recovers on Retry", async () => {
    mockedApi
      .mockRejectedValueOnce(
        new apiModule.ApiError(503, "Translation service temporarily unavailable"),
      )
      .mockResolvedValueOnce({
        translatedText: "Hey! How are you?",
        sourceLang: "ru",
        alreadyInTargetLang: false,
        cached: false,
      });

    render(
      <InlineTranslator
        itemId="comment:9"
        text="Привет! Как дела?"
        targetLang="en"
        label="Translate"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Translate$/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Translation service temporarily unavailable",
      );
    });

    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));

    await waitFor(() => {
      expect(screen.getByText("Hey! How are you?")).toBeInTheDocument();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mockedApi).toHaveBeenCalledTimes(2);
  });
});

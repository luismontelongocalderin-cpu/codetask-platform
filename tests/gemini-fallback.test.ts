import { describe, expect, it } from "vitest";
import type { GoogleGenAI } from "@google/genai";
import {
  extractSuggestedModelFromError,
  GoogleGeminiService,
  isModelNotFoundError,
} from "../packages/core/src/gemini/gemini.service.js";

describe("GoogleGeminiService 404 model fallback", () => {
  it("extracts suggested replacement model from Google 404 deprecation message", () => {
    const err = new Error(
      'got status: 404 Not Found. {"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements.","status":"NOT_FOUND"}}'
    );
    expect(isModelNotFoundError(err)).toBe(true);
    expect(extractSuggestedModelFromError(err)).toBe("gemini-3.5-flash-lite");
  });

  it("automatically falls back to the suggested active model on 404 and caches it", async () => {
    const attemptedModels: string[] = [];

    const mockClient = {
      models: {
        async generateContent(params: { model: string }) {
          attemptedModels.push(params.model);
          if (params.model === "gemini-2.5-flash") {
            throw new Error(
              'got status: 404 Not Found. {"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features.","status":"NOT_FOUND"}}'
            );
          }
          return {
            text: JSON.stringify({
              legible: true,
              needsReview: false,
              detectedExercises: [
                {
                  title: "Ejercicio 1",
                  statement: "Crear un contador",
                  examples: [],
                  mandatoryRequirements: [],
                  optionalRequirements: [],
                  technicalConstraints: [],
                  ambiguousOrIllegibleParts: [],
                },
              ],
              targetFiles: ["index.html"],
              confidence: 0.95,
              warnings: [],
            }),
          };
        },
      },
    } as unknown as GoogleGenAI;

    const service = new GoogleGeminiService({
      apiKey: "test-key",
      model: "gemini-2.5-flash",
      client: mockClient,
    });

    const repoContext = {
      owner: "luismontelongocalderin-cpu",
      repo: "cosmo",
      baseBranch: "main",
      fileTree: ["index.html"],
      relevantFiles: [{ path: "index.html", content: "<html></html>" }],
      techSummary: "HTML5",
    };

    const images = [
      {
        mimeType: "image/jpeg",
        data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        filename: "foto.jpg",
      },
    ];

    const first = await service.analyzeExerciseImages(images, repoContext);
    expect(first.legible).toBe(true);
    expect(attemptedModels).toEqual(["gemini-2.5-flash", "gemini-3.5-flash-lite"]);

    // Second call should directly use the cached working model without hitting 404 again
    await service.analyzeExerciseImages(images, repoContext);
    expect(attemptedModels).toEqual([
      "gemini-2.5-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
    ]);
  });

  it("switches to alternate fallback model immediately when primary returns 503 high demand", async () => {
    const attemptedModels: string[] = [];

    const mockClient = {
      models: {
        async generateContent(params: { model: string }) {
          attemptedModels.push(params.model);
          if (params.model === "gemini-3.5-flash-lite") {
            throw new Error(
              'got status: 503 Service Unavailable. {"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
            );
          }
          return {
            text: JSON.stringify({
              legible: true,
              needsReview: false,
              detectedExercises: [
                {
                  title: "Ejercicio 1",
                  statement: "Hacer algo",
                  examples: [],
                  mandatoryRequirements: [],
                  optionalRequirements: [],
                  technicalConstraints: [],
                  ambiguousOrIllegibleParts: [],
                },
              ],
              targetFiles: ["app.js"],
              confidence: 0.9,
              warnings: [],
            }),
          };
        },
      },
    } as unknown as GoogleGenAI;

    const service = new GoogleGeminiService({
      apiKey: "test-key",
      model: "gemini-3.5-flash-lite",
      client: mockClient,
      inlineRetryDelaysMs: [1],
    });

    const result = await service.analyzeExerciseImages(
      [{ mimeType: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), filename: "a.jpg" }],
      {
        owner: "luismontelongocalderin-cpu",
        repo: "cosmo",
        baseBranch: "main",
        fileTree: ["app.js"],
        relevantFiles: [],
        techSummary: "JS",
      }
    );

    expect(result.legible).toBe(true);
    expect(attemptedModels).toEqual(["gemini-3.5-flash-lite", "gemini-3.5-flash"]);
  });
});

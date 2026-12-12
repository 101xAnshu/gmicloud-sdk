import type { HttpClient, RequestOptions } from "../core/http.js";
import type { ModelList } from "../types/models.js";

export class Models {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  /** `GET /models` on the Inference API: the LLMs available to your key. */
  list(options?: RequestOptions): Promise<ModelList> {
    return this.#http.json<ModelList>({ method: "GET", path: "/models", ...(options ? { options } : {}) });
  }
}

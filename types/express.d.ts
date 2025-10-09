declare module 'express' {
  export interface Request<Params = Record<string, string>, ResBody = unknown, ReqBody = unknown, ReqQuery = Record<string, unknown>> {
    params: Params;
    query: ReqQuery;
    body: ReqBody | undefined;
  }

  export interface Response<ResBody = unknown> {
    json(body: ResBody): Response<ResBody>;
    status(code: number): Response<ResBody>;
  }

  export interface Application {
    use(middleware: unknown): void;
    get<Params = Record<string, string>, ResBody = unknown, ReqBody = unknown, ReqQuery = Record<string, unknown>>(
      path: string,
      handler: (req: Request<Params, ResBody, ReqBody, ReqQuery>, res: Response<ResBody>) => unknown
    ): void;
    patch<Params = Record<string, string>, ResBody = unknown, ReqBody = unknown, ReqQuery = Record<string, unknown>>(
      path: string,
      handler: (req: Request<Params, ResBody, ReqBody, ReqQuery>, res: Response<ResBody>) => unknown
    ): void;
    listen(port: number, callback?: () => void): void;
  }

  export interface Express extends Application {
    (): Application;
    json: () => unknown;
  }

  const express: Express;
  export default express;
}

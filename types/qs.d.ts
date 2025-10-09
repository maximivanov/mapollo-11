declare module 'qs' {
  export interface ParsedQs {
    [key: string]: string | string[] | ParsedQs | ParsedQs[] | undefined;
  }
}

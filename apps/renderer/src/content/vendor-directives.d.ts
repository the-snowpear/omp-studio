export interface Directive {
  name: string;
  kind: string;
  title: string;
  end: number;
  bodyStart: number;
  bodyEnd: number;
}
export function directiveReader(source: string, parent?: string): (offset: number) => Directive | undefined;

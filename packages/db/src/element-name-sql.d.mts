export declare const CLICK_NAME_WORDS: {
  named: string; unnamed: string; withId: string;
  kinds: Record<'box' | 'list' | 'tick' | 'button', string>;
  things: Record<'link' | 'button' | 'picture' | 'icon' | 'video' | 'text' | 'section', string>;
  bare: Record<'link' | 'button' | 'picture' | 'icon' | 'video' | 'text' | 'section', string>;
};
export declare function elementTextSql(el: string): string;
export declare function elementMarkupNameSql(el: string): string;
export declare function elementNameSql(el: string): string;

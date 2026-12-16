// CVL-921 S19 (owner ruling 15 Nov, to-do 19): /demo opened on its own says it is sample data, as /try's own bar does
// ("Interactive demo · Sample data", Home Page/site/try.html). Inside /try's frame that bar already says it: no second one.
export const DEMO_LABEL = 'Interactive demo · Sample data';
export const showsDemoLabel = (base, framed) => base === '/demo/' && !framed;

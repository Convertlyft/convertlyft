// CVL-479: where a writer's invite waits while they sign in with Google or GitHub (BriefInvitePage parks it; the
// dashboard sends them back to it once they are in). A module of its own, so neither side imports the other's chunk.
export const PENDING_BRIEF_INVITE = 'cvl.briefInvite';
// #1839 review: the writer's one brief (#/writer-brief/<id>, a brief id, never a token), parked the same way.
export const PENDING_WRITER_BRIEF = 'cvl.writerBrief';

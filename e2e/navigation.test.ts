/**
 * AP-UI-02 navigation model (unit; no browser). buildTopBar, buildNavigation and the tab strips for every course role and
 * the administrator: a student inside a course gets exactly six course links; no label or href appears twice across the
 * top bar and the sidebar; and every role can still reach exactly the pages it could reach before AP-UI-02 (a snapshot of
 * the old sidebar's links, recorded from apps/web/src/components/layout/navigation.ts before the change), plus the new
 * notification preferences link. Pages that left the menus stay one click away: course announcements ("See all" on the
 * course home), institution announcements ("View all" on the dashboard), recordings, messages and groups (tab strips).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CourseRole } from '../apps/web/src/lib/api/types.ts';
import { buildNavigation, buildTopBar, discussionTabs, liveClassTabs } from '../apps/web/src/components/layout/navigation.ts';
import { MESSAGES, type Locale } from './support.ts';

const C = '11111111-1111-1111-1111-111111111111';
const PATH = `/courses/${C}`;

type Case = { name: string; systemRole: 'user' | 'administrator'; role: CourseRole | null; managesPrograms?: boolean };
const CASES: Case[] = [
  { name: 'student', systemRole: 'user', role: 'student' },
  { name: 'instructor', systemRole: 'user', role: 'instructor' },
  { name: 'non_editing_instructor', systemRole: 'user', role: 'non_editing_instructor' },
  { name: 'design_team', systemRole: 'user', role: 'design_team' },
  { name: 'administrator', systemRole: 'administrator', role: null },
  { name: 'administrator+instructor', systemRole: 'administrator', role: 'instructor' },
  { name: 'program_manager+student', systemRole: 'user', role: 'student', managesPrograms: true },
];

/** The old sidebar's links inside a course (workspace, administration and course sections), recorded before AP-UI-02. */
const ADMIN = ['/admin', '/admin/academics', '/admin/audit-log', '/admin/certificates', '/admin/communications', '/admin/courses', '/admin/forums', '/admin/groups', '/admin/integrations', '/admin/messaging', '/admin/programs', '/admin/rubrics', '/admin/setup', '/admin/users'];
/** Administration pages added after AP-UI-02. */
const ADDED_ADMIN = ['/admin/study-packs'];
// AP-UX-01: Course admin › Import tools, for whoever edits the course's content.
const edits = (k: Case) => k.role === 'instructor' || k.role === 'design_team' || k.systemRole === 'administrator';
const WORKSPACE = ['/announcements', '/calendar', '/certificates', '/courses', '/dashboard', '/messages', '/notifications'];
const c = (...pages: string[]) => pages.map((page) => (page ? `/courses/:id/${page}` : '/courses/:id'));
const BEFORE: Record<string, { count: number; hrefs: string[] }> = {
  student: { count: 18, hrefs: [...WORKSPACE, '/groups', ...c('', 'announcements', 'calendar', 'certificates', 'forum', 'grades', 'groups', 'messages', 'recordings', 'tutor')] },
  instructor: { count: 20, hrefs: [...WORKSPACE, ...c('', 'announcements', 'at-risk', 'calendar', 'certificates', 'email', 'forum', 'grades', 'groups', 'messages', 'recordings', 'rubrics', 'tutor')] },
  non_editing_instructor: { count: 18, hrefs: [...WORKSPACE, ...c('', 'announcements', 'at-risk', 'calendar', 'certificates', 'forum', 'grades', 'groups', 'messages', 'recordings', 'tutor')] },
  design_team: { count: 12, hrefs: [...WORKSPACE, ...c('', 'announcements', 'calendar', 'recordings', 'rubrics')] },
  administrator: { count: 32, hrefs: [...WORKSPACE, ...ADMIN, ...c('', 'announcements', 'at-risk', 'calendar', 'certificates', 'email', 'forum', 'grades', 'groups', 'recordings', 'rubrics')] },
  'administrator+instructor': {
    count: 34,
    hrefs: [...WORKSPACE, ...ADMIN, ...c('', 'announcements', 'at-risk', 'calendar', 'certificates', 'email', 'forum', 'grades', 'groups', 'messages', 'recordings', 'rubrics', 'tutor')],
  },
  'program_manager+student': { count: 19, hrefs: [...WORKSPACE, '/academic', '/groups', ...c('', 'announcements', 'calendar', 'certificates', 'forum', 'grades', 'groups', 'messages', 'recordings', 'tutor')] },
};
/** Links that live in a page rather than a menu: the dashboard's "View all" announcements and the course home's "See all". */
const IN_PAGE = ['/announcements', '/courses/:id/announcements'];

function build(locale: Locale, k: Case) {
  const t = MESSAGES[locale];
  const roles = new Map<string, CourseRole | null>(k.role ? [[C, k.role]] : []);
  const user = { systemRole: k.systemRole };
  const top = buildTopBar(t, user, roles, k.managesPrograms ?? false)!;
  const sections = buildNavigation(t, user, PATH, roles);
  const tabs = [...liveClassTabs(t, C), ...discussionTabs(t, C, k.role, k.systemRole === 'administrator')];
  return { top, sections, tabs };
}
const norm = (href: string) => href.replace(C, ':id');

describe('navigation (AP-UI-02)', () => {
  it('a student inside a course gets exactly the six course links, in order', () => {
    for (const locale of ['en', 'es'] as const) {
      const t = MESSAGES[locale].nav;
      const { sections } = build(locale, CASES[0]!);
      assert.deepEqual(
        sections.map((s) => [s.id, s.items.map((i) => [i.label, norm(i.href)])]),
        [
          [
            'course',
            [
              [t.courseHome, '/courses/:id'],
              [t.liveClasses, '/courses/:id/calendar'],
              [t.discussion, '/courses/:id/forum'],
              [t.grades, '/courses/:id/grades'],
              [t.studyAssistant, '/courses/:id/tutor'],
              [t.certificates, '/courses/:id/certificates'],
            ],
          ],
        ],
      );
    }
  });

  it('staff get the same first three items, then the Teaching and Course admin groups', () => {
    const t = MESSAGES.en.nav;
    const shape = (k: Case) => build('en', k).sections.filter((s) => !s.id.startsWith('admin-')).map((s) => [s.id, s.items.map((i) => i.label)]);
    assert.deepEqual(shape(CASES[1]!), [
      ['course', [t.courseHome, t.liveClasses, t.discussion]],
      ['teaching', [t.gradebook, t.atRisk, t.studyAssistant, t.certificates]],
      ['course-admin', [t.rubrics, MESSAGES.en.courseEmail.navLabel, t.importTools]],
    ]);
    assert.deepEqual(shape(CASES[2]!), [
      ['course', [t.courseHome, t.liveClasses, t.discussion]],
      ['teaching', [t.gradebook, t.atRisk, t.studyAssistant, t.certificates]],
    ]);
    assert.deepEqual(shape(CASES[3]!), [
      ['course', [t.courseHome, t.liveClasses]],
      ['course-admin', [t.rubrics, t.importTools]],
    ]);
    assert.deepEqual(shape(CASES[4]!), [
      ['course', [t.courseHome, t.liveClasses, t.discussion]],
      ['teaching', [t.gradebook, t.atRisk, t.certificates]],
      ['course-admin', [t.rubrics, MESSAGES.en.courseEmail.navLabel, t.importTools]],
    ]);
  });

  it('the administration links: the same 14 plus Study packs (AP-STUDY-07A), grouped under People, Academics, Communication and System', () => {
    const t = MESSAGES.en.nav;
    const admin = build('en', CASES[4]!).sections.filter((s) => s.id.startsWith('admin-'));
    assert.deepEqual(
      admin.map((s) => s.title),
      [t.adminPeople, t.adminAcademics, t.adminCommunication, t.adminSystem],
    );
    assert.deepEqual(admin.flatMap((s) => s.items.map((i) => i.href)).sort(), [...ADMIN, ...ADDED_ADMIN].sort());
    assert.equal(build('en', CASES[0]!).sections.some((s) => s.id.startsWith('admin-')), false, 'not for other users');
  });

  it('the top bar: Home, My courses, Calendar; Messages and Notifications; the profile menu', () => {
    const t = MESSAGES.en.nav;
    const student = build('en', CASES[0]!).top;
    assert.deepEqual(student.links.map((i) => [i.label, i.href]), [[t.home, '/dashboard'], [t.myCourses, '/courses'], [t.calendar, '/calendar']]);
    assert.deepEqual(student.icons.map((i) => [i.label, i.href, i.badge]), [[t.messages, '/messages', 'messages'], [t.notifications, '/notifications', 'notifications']]);
    assert.deepEqual(student.profile.map((i) => i.href), ['/certificates', '/groups', '/notifications/preferences']);
    assert.deepEqual(build('en', CASES[1]!).top.profile.map((i) => i.href), ['/certificates', '/meeting-account', '/notifications/preferences'], 'My groups for students only; My meeting account (AP-MEET-04) for who schedules classes');
    assert.deepEqual(CASES.filter((k) => build('en', k).top.profile.some((i) => i.href === '/meeting-account')), CASES.filter((k) => k.role === 'instructor' || k.systemRole === 'administrator'));
    assert.deepEqual(build('en', CASES[6]!).top.profile.map((i) => i.href), ['/certificates', '/groups', '/notifications/preferences', '/academic'], 'Academic management for program managers');
    assert.ok(!build('en', CASES[4]!).top.profile.some((i) => i.href === '/academic'), 'administrators use the administration menu');
  });

  for (const locale of ['en', 'es'] as const) {
    it(`${locale.toUpperCase()}: no label or href appears twice across the top bar and the sidebar`, () => {
      for (const k of CASES) {
        const { top, sections } = build(locale, k);
        const items = [...top.links, ...top.icons, ...top.profile, ...sections.flatMap((s) => s.items)];
        const dup = (values: string[]) => values.filter((value, index) => values.indexOf(value) !== index);
        assert.deepEqual(dup(items.map((i) => i.label)), [], `${k.name}: labels`);
        assert.deepEqual(dup(items.map((i) => i.href)), [], `${k.name}: hrefs`);
        assert.deepEqual(dup(sections.map((s) => s.title)), [], `${k.name}: group headings`);
      }
    });
  }

  it('every role reaches exactly the pages it reached before (plus notification preferences, My meeting account for who schedules classes, and the administration pages added since)', () => {
    for (const k of CASES) {
      const { top, sections, tabs } = build('en', k);
      const reachable = new Set([...top.links, ...top.icons, ...top.profile, ...sections.flatMap((s) => s.items), ...tabs].map((i) => norm(i.href)));
      for (const href of IN_PAGE) if (BEFORE[k.name]!.hrefs.includes(href)) reachable.add(href);
      const expected = new Set([...BEFORE[k.name]!.hrefs, '/notifications/preferences', ...(edits(k) ? ['/courses/:id/import-tools'] : []), ...(k.role === 'instructor' || k.systemRole === 'administrator' ? ['/meeting-account'] : []), ...(k.systemRole === 'administrator' ? ADDED_ADMIN : [])]);
      assert.deepEqual([...reachable].sort(), [...expected].sort(), k.name);
      assert.equal(new Set(BEFORE[k.name]!.hrefs).size, BEFORE[k.name]!.count, `${k.name}: snapshot`);
    }
  });

  it('fewer links in view inside a course (top bar and sidebar)', () => {
    const visible = (k: Case) => {
      const { top, sections } = build('en', k);
      return top.links.length + top.icons.length + sections.reduce((n, s) => n + s.items.length, 0);
    };
    assert.deepEqual(
      Object.fromEntries(CASES.slice(0, 5).map((k) => [k.name, [BEFORE[k.name]!.count, visible(k)]])),
      { student: [18, 11], instructor: [20, 15], non_editing_instructor: [18, 12], design_team: [12, 9], administrator: [32, 29] },
    );
  });

  it('the tab strips show only the pages the role may use', () => {
    const t = MESSAGES.en.nav;
    assert.deepEqual(liveClassTabs(MESSAGES.en, C).map((i) => i.label), [t.calendar, t.recordings]);
    assert.deepEqual(discussionTabs(MESSAGES.en, C, 'student', false).map((i) => i.label), [t.forum, t.messages, t.groups]);
    assert.deepEqual(discussionTabs(MESSAGES.en, C, null, true).map((i) => i.label), [t.forum, t.groups], 'administrators do not use course messages');
    assert.deepEqual(discussionTabs(MESSAGES.en, C, 'design_team', false), []);
  });

  it('AP-PROG-01: Certificates appears only in certification courses (and when the type is not known yet)', () => {
    const hrefs = (role: CourseRole | null, systemRole: 'user' | 'administrator', type?: 'academic' | 'certification') =>
      buildNavigation(MESSAGES.en, { systemRole }, PATH, new Map(role ? [[C, role]] : []), type ? new Map([[C, type]]) : new Map())
        .flatMap((section) => section.items.map((item) => norm(item.href)))
        .filter((href) => href === '/courses/:id/certificates');
    for (const [role, systemRole] of [
      ['student', 'user'],
      ['instructor', 'user'],
      ['non_editing_instructor', 'user'],
      [null, 'administrator'],
    ] as const) {
      assert.deepEqual(hrefs(role, systemRole, 'certification'), ['/courses/:id/certificates'], `${role ?? systemRole}: certification`);
      assert.deepEqual(hrefs(role, systemRole, 'academic'), [], `${role ?? systemRole}: academic`);
      assert.deepEqual(hrefs(role, systemRole), ['/courses/:id/certificates'], `${role ?? systemRole}: unknown`);
    }
    // Roles that never had the page keep not having it.
    assert.deepEqual(hrefs('design_team', 'user', 'certification'), []);
  });
});

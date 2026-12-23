import type { Rule } from './types.ts';

const cache = 'Downloaded or generated copies that the tool can recreate';

/** Written for this project from each tool's own documentation. No source, no rule. */
export const RULES: Rule[] = [
  { id: 'gradle', name: 'Gradle cache', path: '.gradle/caches', items: 'children', why: cache,
    cost: 'The next Android or Gradle build downloads what it needs', processes: ['gradle', 'org.gradle.launcher.daemon.bootstrap.GradleDaemon', 'Android Studio'],
    action: { type: 'delete' }, source: 'https://docs.gradle.org/current/userguide/directory_layout.html' },
  { id: 'npm', name: 'npm cache', path: '.npm/_cacache', items: 'whole', why: cache,
    cost: 'The next npm install downloads packages again', processes: ['npm', 'npx'],
    action: { type: 'command', argv: ['npm', 'cache', 'clean', '--force', '--cache', '<home>/.npm'] }, source: 'https://docs.npmjs.com/cli/v11/commands/npm-cache' },
  { id: 'yarn', name: 'Yarn cache', path: 'Library/Caches/Yarn', items: 'whole', why: cache,
    cost: 'The next yarn install downloads packages again', processes: ['yarn'],
    action: { type: 'command', argv: ['yarn', 'cache', 'clean', '--cache-folder', '<home>/Library/Caches/Yarn'] }, source: 'https://classic.yarnpkg.com/lang/en/docs/cli/cache/' },
  { id: 'pnpm', name: 'pnpm store', path: 'Library/pnpm/store', items: 'whole', why: 'Packages no project on this Mac uses any more',
    cost: 'Downloads again if a project needs them', processes: ['pnpm'], toolDecides: true,
    action: { type: 'command', argv: ['pnpm', 'store', 'prune', '--store-dir', '<home>/Library/pnpm/store'] }, source: 'https://pnpm.io/cli/store' },
  { id: 'cocoapods', name: 'CocoaPods cache', path: 'Library/Caches/CocoaPods', items: 'whole', why: cache,
    cost: 'The next pod install downloads pods again', processes: ['pod'],
    action: { type: 'command', argv: ['pod', 'cache', 'clean', '--all'] }, source: 'https://guides.cocoapods.org/terminal/commands.html' },
  // Not `brew cleanup`: that also uninstalls old versions and unused programs.
  { id: 'homebrew', name: 'Homebrew download', path: 'Library/Caches/Homebrew/downloads', items: 'files', why: 'Installer files kept after Homebrew has used them',
    cost: 'Downloads again if you reinstall', processes: ['brew', 'brew.sh', 'brew.rb'],
    action: { type: 'delete' }, source: 'https://docs.brew.sh/Manpage' },
  { id: 'xcode-derived', name: 'Xcode build data', path: 'Library/Developer/Xcode/DerivedData', items: 'children', why: 'Build results and indexes Xcode recreates',
    cost: 'The next Xcode build is slower', processes: ['Xcode', 'xcodebuild'],
    action: { type: 'delete' }, source: 'https://developer.apple.com/documentation/xcode/build-settings-reference' },
  { id: 'xcode-devices', name: 'Xcode device support', path: 'Library/Developer/Xcode/iOS DeviceSupport', items: 'children', why: 'Debugging files copied from iPhones you connected',
    cost: 'Copied again when you next connect that iOS version; needed to read its old crash logs', processes: ['Xcode', 'xcodebuild'], review: true,
    action: { type: 'delete' }, source: 'https://developer.apple.com/documentation/xcode/adding-identifiable-symbol-names-to-a-crash-report' },
  { id: 'xcode-archives', name: 'Xcode archive', path: 'Library/Developer/Xcode/Archives', items: 'children', why: 'Past App Store builds',
    cost: 'Cannot be recreated; needed to read crash reports from those versions', processes: ['Xcode', 'xcodebuild'], review: true,
    action: { type: 'delete' }, source: 'https://developer.apple.com/documentation/xcode/building-your-app-to-include-debugging-information' },
  { id: 'chrome', name: 'Chrome cache', path: 'Library/Caches/Google/Chrome', items: 'children', why: 'Copies of web pages; not bookmarks, passwords or history',
    cost: 'Sites load slightly slower the first time', processes: ['Google Chrome'],
    action: { type: 'delete' }, source: 'https://support.google.com/chrome/answer/2392709' },
];

// ShowSource: what the user gives (a show folder, a dropped folder or files,
// the dev server's /__show/ route) turned into what the player loads.
//
//   const folder = await pickShowFolder();      // or takeDrop(e.dataTransfer),
//                                               // openShowRoute(), fromFileInput(input.files)
//   const cat = await catalogueShow(folder);    // cat.sequences: name, size, folder, song
//   const opened = await openSequence(cat, cat.sequences[0]);
//   player.load(opened.inputs);                 // see SourceShowInputs

export type { DirectoryEntryLike, DirectoryHandleLike, FolderEntry, ShowFolder, SourceFile, WalkedFile } from './folder.ts';
export { MAX_DEPTH, directoryEntryFolder, directoryHandleFolder, filesFolder, findFile, memoryFolder, walkFolder } from './folder.ts';
export type { FetchLike, HttpAccessOptions } from './http.ts';
export { SHOW_ROUTE, httpAccess, openShowRoute, showRouteFolder } from './http.ts';
export type { Catalogue, MeshMatch, OpenedSequence, SequenceEntry, SongMatch, SourceErrorCode, SourceProblem, SourceShowInputs } from './catalogue.ts';
export { ShowSourceError, catalogueShow, matchPath, matchSongs, meshObjects, openSequence, openSequenceFile, showResolver } from './catalogue.ts';
export { canPickFolder, fromFileInput, pickShowFolder, takeDrop } from './browser.ts';
export type { WritableDirectoryLike, WritableFileLike } from './folder.ts';
export { handleReader, handleWriter, readSettingsText, routePatcher, sameShowFolder, settingsTarget } from './settings-file.ts';
export type { FilePoll, PollOptions, ShowFilesMessage, Stamp } from './watch.ts';
export { SETTLE_MS, SHOW_FILES_EVENT, Settler, isShowFilesMessage, pollFiles, sameStamp } from './watch.ts';

import { msg } from "gt-react-native";

export const COMPOSER_ATTACHMENT_ACTIONS = [
  {
    id: "camera",
    preference: "showCameraAction",
    title: msg("Take Photo or Video"),
    image: "camera",
  },
  {
    id: "photos",
    preference: "showPhotoLibraryAction",
    title: msg("Photo Library"),
    image: "photo",
  },
  { id: "files", preference: "showFilesAction", title: msg("Choose Files"), image: "folder" },
] as const;

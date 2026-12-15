import { MobileAudio } from "./MobileAudio";

/** The one audio pipeline of the app (input + analysis), shared by the stage and the screens. */
export const audio = new MobileAudio();

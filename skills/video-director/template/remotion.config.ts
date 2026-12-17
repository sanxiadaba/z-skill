import {Config} from '@remotion/cli/config';

// Final-video defaults: drive every render/renderMedia call with the same palette settings.
Config.setVideoImageFormat('png');
Config.setColorSpace('bt709');
Config.setPixelFormat('yuv420p');
Config.setCodec('h264');
Config.setCrf(16);
Config.setOverwriteOutput(true);

// Ported from game/settings.py and the class constants of game/autonomous_game.py
export const WIDTH = 1280;
export const HEIGHT = 640;
export const FPS = 60;
export const DT = 1 / FPS;
export const PLAYER_SPEED = 400;
export const SPRITE_W = 64;
export const SPRITE_H = 86;

export const KILL_RANGE = 120;
export const BODY_DETECT_RANGE = 200;
export const KILL_COOLDOWN = 600;
export const MEETING_COOLDOWN = 900;
export const MEETING_ALERT_TICKS = 90;
export const MEETING_DIALOGUE_TICKS = 12 * FPS;
export const MEETING_VOTE_MIN_TICKS = 3 * FPS;
export const MEETING_VOTE_TICKS = 600;
export const EJECT_TICKS = 180;
export const MAX_GAME_TICKS = 36000;
export const AUTO_MEETING_INTERVAL = 7200;
export const PRE_GAME_TRADING_TICKS = 30 * FPS;

export const COLOURS = [
  "Black", "Blue", "Brown", "Green", "Orange", "Pink", "Purple", "Red", "White", "Yellow",
] as const;
export type Colour = (typeof COLOURS)[number];

export const COLOUR_RGB: Record<Colour, string> = {
  Red: "rgb(255,60,60)", Blue: "rgb(60,120,255)", Green: "rgb(60,220,60)",
  Orange: "rgb(255,165,0)", Yellow: "rgb(255,255,80)", Black: "rgb(160,160,160)",
  Brown: "rgb(180,110,50)", Pink: "rgb(255,130,200)", Purple: "rgb(180,80,220)",
  White: "rgb(230,230,230)",
};

export type Direction = "UP" | "DOWN" | "LEFT" | "RIGHT";
export const DIRECTIONS: Direction[] = ["UP", "DOWN", "LEFT", "RIGHT"];

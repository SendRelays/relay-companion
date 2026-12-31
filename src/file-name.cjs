"use strict";

/**
 * A file name cut to `max` characters that still ends in its extension. The
 * extension is what opens the file, for a person and for their agent, and image
 * makers put a whole prompt in front of it.
 */
function cutFileName(name, max) {
  if (name.length <= max) return name;
  const extension = /\.[A-Za-z0-9]{1,12}$/.exec(name)?.[0] || "";
  // Never half of an emoji, nor a space or dot left at the cut.
  const stem = name.slice(0, max - extension.length).replace(/[\uD800-\uDBFF]$/, "").replace(/[. ]+$/, "");
  return `${stem}${extension}`;
}

module.exports = { cutFileName };

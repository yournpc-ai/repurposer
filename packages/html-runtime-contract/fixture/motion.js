// All canvas pixels are a function of the absolute output frame and declared parameters.
export function draw(canvas, frame, params) {
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = params.fill;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = params.accent;
  ctx.fillRect(frame * params.step % canvas.width, 0, 6, canvas.height);
}

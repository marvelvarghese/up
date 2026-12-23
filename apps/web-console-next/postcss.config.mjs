export default {
  plugins: {
    tailwindcss: {},
    // RC-5: pixel font sizes become rem, so text follows the reader's text size.
    "./postcss-font-rem.cjs": {},
    autoprefixer: {},
  },
};

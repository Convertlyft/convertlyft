import * as React from 'react';
import PropTypes from 'prop-types';
import { ThemeProvider, createTheme } from '@mui/material/styles';

import { inputsCustomizations } from './customizations/inputs';
import { dataDisplayCustomizations } from './customizations/dataDisplay';
import { feedbackCustomizations } from './customizations/feedback';
import { navigationCustomizations } from './customizations/navigation';
import { surfacesCustomizations } from './customizations/surfaces';
import { colorSchemes, typography, shadows, shape, CSS_VAR_PREFIX } from './themePrimitives';
import { lookCPalette } from './lookC';

// Look C's colour tokens (lookC.js) ride in each scheme's palette, so they exist as live CSS variables.
const schemes = Object.fromEntries(
  Object.entries(colorSchemes).map(([k, sch]) => [k, { ...sch, palette: { ...sch.palette, lookC: lookCPalette[k] } }]),
);

function AppTheme(props) {
  const { children, disableCustomTheme, themeComponents, forceLight } = props;
  const theme = React.useMemo(() => {
    return disableCustomTheme
      ? {}
      : createTheme({
          // [removed when published: a note that named a real site or a private business detail]
          cssVariables: {
            colorSchemeSelector: 'data-mui-color-scheme',
            cssVarPrefix: CSS_VAR_PREFIX,
          },
          // A surface that lives inside the light marketing site (the chat
          // widget) registers the light scheme only, so there is nothing for
          // a remembered dark mode to switch it to.
          colorSchemes: forceLight ? { light: schemes.light } : schemes, // [removed when published: a note that named a real site or a private business detail]
          typography,
          shadows,
          shape,
          components: {
            ...inputsCustomizations,
            ...dataDisplayCustomizations,
            ...feedbackCustomizations,
            ...navigationCustomizations,
            ...surfacesCustomizations,
            ...themeComponents,
          },
        });
  }, [disableCustomTheme, forceLight, themeComponents]);
  if (disableCustomTheme) {
    return <React.Fragment>{children}</React.Fragment>;
  }
  return (
    <ThemeProvider
      theme={theme}
      disableTransitionOnChange
      // Light-only surfaces neither read nor write the remembered mode.
      {...(forceLight ? { defaultMode: 'light', storageManager: null } : {})}
    >
      {children}
    </ThemeProvider>
  );
}

AppTheme.propTypes = {
  children: PropTypes.node,
  /**
   * This is for the docs site. You can ignore it or remove it.
   */
  disableCustomTheme: PropTypes.bool,
  /** Light scheme only, with no mode storage — for surfaces embedded in the marketing site. */
  forceLight: PropTypes.bool,
  themeComponents: PropTypes.object,
};

export default AppTheme;

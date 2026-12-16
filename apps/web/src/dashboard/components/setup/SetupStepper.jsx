import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Skeleton from '@mui/material/Skeleton';
import Step from '@mui/material/Step';
import StepButton from '@mui/material/StepButton';
import Stepper from '@mui/material/Stepper';
import Typography from '@mui/material/Typography';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { SEVERITIES } from '../../internals/severity';
import { WIZARD_STEPS } from '../../internals/wizard-logic';

// Where you are (app audit 2026-09-30, 01-first-day/setup). From 1200 px a
// vertical MUI Stepper pinned beside the card; below that, one row — three dots
// and "Step n of 3 · <step>" — that opens the steps as a menu. The step on
// screen is always marked (bold, a primary bar), even when it is also done.
// Green only for done; the one amber is the "None in the last day" caption.

const Sub = ({ sub }) =>
  sub?.text ? (
    <Typography variant="caption" sx={{ display: 'block', lineHeight: 1.4, overflowWrap: 'anywhere', color: sub.warn ? SEVERITIES.warn.ink : 'text.secondary' }}>
      {sub.text}
    </Typography>
  ) : null;

Sub.propTypes = { sub: PropTypes.object };

const BAR = {
  content: '""',
  position: 'absolute',
  left: 0,
  top: 6,
  bottom: 6,
  width: 3,
  borderRadius: '2px',
  bgcolor: 'primary.main',
};

function Pinned({ step, done, subs, onGo }) {
  const at = WIZARD_STEPS.findIndex((s) => s.id === step);
  return (
    <Stepper nonLinear orientation="vertical" activeStep={at} connector={null}>
      {WIZARD_STEPS.map((s, i) => {
        const cur = i === at;
        return (
          <Step
            key={s.id}
            completed={done[i]}
            // One hairline from each step's icon down to the next one's.
            sx={{ position: 'relative', '&:not(:last-of-type)::after': { content: '""', position: 'absolute', left: '19.5px', top: 30, bottom: -8, width: '1px', bgcolor: 'divider' } }}
          >
            <StepButton
              onClick={() => onGo(s.id)}
              aria-current={cur ? 'step' : undefined}
              optional={<Sub sub={subs[i]} />}
              sx={{
                position: 'relative',
                m: 0,
                py: 1,
                pl: 1.75,
                pr: 1,
                borderRadius: 1,
                textAlign: 'left',
                '&:hover': { bgcolor: 'action.hover' },
                '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: '2px' },
                '& .MuiStepLabel-iconContainer': { alignSelf: 'flex-start', pt: '5px', pr: 1.5 },
                '& .MuiStepLabel-label': { fontSize: 14, fontWeight: 500, color: 'text.primary' },
                '& .MuiStepLabel-label.Mui-active': { opacity: 1, fontWeight: 700 },
                ...(cur ? { '&::before': BAR } : {}),
              }}
            >
              {s.label}
            </StepButton>
          </Step>
        );
      })}
    </Stepper>
  );
}

Pinned.propTypes = { done: PropTypes.array, onGo: PropTypes.func, step: PropTypes.string, subs: PropTypes.array };

/** One 10 px dot: a tick when done, a ring when on screen, hollow otherwise. */
function Dot({ done, cur }) {
  if (done) {
    return (
      <CheckCircleRoundedIcon
        sx={{ fontSize: 12, color: 'success.main', borderRadius: '50%', ...(cur ? { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '1px' } : {}) }}
      />
    );
  }
  return <Box component="span" sx={{ width: 10, height: 10, borderRadius: '50%', border: cur ? '2px solid' : '1px solid', borderColor: cur ? 'primary.main' : 'text.faint' }} />;
}

Dot.propTypes = { cur: PropTypes.bool, done: PropTypes.bool };

function Compact({ step, done, subs, onGo }) {
  const [anchor, setAnchor] = React.useState(null);
  const at = WIZARD_STEPS.findIndex((s) => s.id === step);
  const close = () => setAnchor(null);
  return (
    <>
      <ButtonBase
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        aria-label={`Setup steps, step ${at + 1} of 3`}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{
          width: '100%',
          justifyContent: 'flex-start',
          gap: 1.5,
          px: 1.5,
          py: 1.25,
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: 1,
          bgcolor: 'background.paper',
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: '2px' },
        }}
      >
        <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          {WIZARD_STEPS.map((s, i) => <Dot key={s.id} done={done[i]} cur={i === at} />)}
        </Box>
        <Typography component="span" variant="body2" sx={{ flex: 1, minWidth: 0, fontWeight: 600, textAlign: 'left' }}>
          Step {at + 1} of 3 · {WIZARD_STEPS[at]?.label}
        </Typography>
        <ExpandMoreRoundedIcon sx={{ fontSize: 20, color: 'text.secondary', transform: anchor ? 'rotate(180deg)' : 'none' }} />
      </ButtonBase>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={close}
        slotProps={{ paper: { sx: { width: anchor?.clientWidth, mt: 0.5 } }, list: { 'aria-label': 'Setup steps' } }}
      >
        {WIZARD_STEPS.map((s, i) => (
          <MenuItem
            key={s.id}
            selected={i === at}
            aria-current={i === at ? 'step' : undefined}
            onClick={() => {
              close();
              onGo(s.id);
            }}
            sx={{ alignItems: 'flex-start', gap: 1.5, py: 1 }}
          >
            <Box sx={{ display: 'flex', pt: '5px' }}><Dot done={done[i]} cur={i === at} /></Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: i === at ? 700 : 500 }}>{s.label}</Typography>
              <Sub sub={subs[i]} />
            </Box>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

Compact.propTypes = Pinned.propTypes;

function Loading() {
  return (
    <Box aria-hidden="true">
      <Box sx={{ display: { xs: 'none', lg: 'block' } }}>
        {[0, 1, 2].map((i) => (
          <Box key={i} sx={{ display: 'flex', gap: 1.5, py: 1, pl: 1.75 }}>
            <Skeleton variant="circular" width={12} height={12} sx={{ mt: '5px' }} />
            <Box>
              <Skeleton variant="text" width={96} />
              <Skeleton variant="text" width={128} sx={{ fontSize: 12 }} />
            </Box>
          </Box>
        ))}
      </Box>
      <Box sx={{ display: { xs: 'flex', lg: 'none' }, alignItems: 'center', gap: 1.5, px: 1.5, py: 1.25, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
        {[0, 1, 2].map((i) => <Skeleton key={i} variant="circular" width={10} height={10} />)}
        <Skeleton variant="text" width={140} />
      </Box>
    </Box>
  );
}

export default function SetupStepper({ step, done, subs, onGo, loading = false }) {
  if (loading || !step) {
    return (
      <Box sx={{ width: { lg: 208 }, flexShrink: 0 }}>
        <Loading />
      </Box>
    );
  }
  return (
    <Box sx={{ width: { lg: 208 }, flexShrink: 0, position: { lg: 'sticky' }, top: { lg: 24 } }}>
      <Box component="nav" aria-label="Setup steps" sx={{ display: { xs: 'none', lg: 'block' } }}>
        <Pinned step={step} done={done} subs={subs} onGo={onGo} />
      </Box>
      <Box sx={{ display: { xs: 'block', lg: 'none' } }}>
        <Compact step={step} done={done} subs={subs} onGo={onGo} />
      </Box>
    </Box>
  );
}

SetupStepper.propTypes = {
  done: PropTypes.array,
  loading: PropTypes.bool,
  onGo: PropTypes.func,
  step: PropTypes.string,
  subs: PropTypes.array,
};

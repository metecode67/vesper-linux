process.env.PROGRAMS = 'ghc=$ghc --version; php=$php -r "echo 6*7;"; maxima=$echo "factor(x^2-1);" | maxima | tail -n 4; noto-fonts=-; ruby=-; gnucash'; require('./x-try.js');
